import CDuckDB
import Foundation

struct DatabaseError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

/// An in-memory DuckDB with one connection. Not thread safe: the engine's worker is its only user.
final class Database {
  private var database: duckdb_database?
  private var connection: duckdb_connection?

  /// The extensions compiled into the app: registered once, before the first database opens.
  private static let extensionsRegistered: Bool = {
    let all: [duckdb_extension_describe_t] = [
      duckdb_extension_core_functions_describe, duckdb_extension_icu_describe, duckdb_extension_parquet_describe,
    ]
    return all.allSatisfy { duckdb_register_static_extension($0) == 0 }
  }()

  init() throws {
    guard Self.extensionsRegistered else { throw DatabaseError(message: "The database lacks its extensions") }
    guard duckdb_open(nil, &database) == DuckDBSuccess, duckdb_connect(database, &connection) == DuckDBSuccess else {
      throw DatabaseError(message: "The database did not start")
    }
  }

  deinit {
    duckdb_disconnect(&connection)
    duckdb_close(&database)
  }

  /// Runs a statement; the result is the JSON that `mobile/native/rows.ts` reads (names, kinds, columns, count).
  @discardableResult
  func query(_ sql: String) throws -> String {
    var result = duckdb_result()
    defer { duckdb_destroy_result(&result) }
    guard duckdb_query(connection, sql, &result) == DuckDBSuccess else {
      throw DatabaseError(message: duckdb_result_error(&result).map { String(cString: $0) } ?? "The query failed")
    }
    var columns = try (0..<duckdb_column_count(&result)).map { try ColumnWriter(&result, $0) }
    defer { for i in columns.indices { columns[i].close() } }
    var count: UInt64 = 0
    while let chunk = duckdb_fetch_chunk(result) {
      var owned: duckdb_data_chunk? = chunk
      defer { duckdb_destroy_data_chunk(&owned) }
      let size = duckdb_data_chunk_get_size(chunk)
      for i in columns.indices { columns[i].append(duckdb_data_chunk_get_vector(chunk, UInt64(i)), size) }
      count += size
    }
    let names = columns.map { JSONText.quoted($0.name) }.joined(separator: ",")
    let kinds = columns.map { "\"\($0.kind)\"" }.joined(separator: ",")
    let values = columns.map { "[\($0.text)]" }.joined(separator: ",")
    return "{\"names\":[\(names)],\"kinds\":[\(kinds)],\"columns\":[\(values)],\"count\":\(count)}"
  }
}

/// Collects one column as JSON values.
private struct ColumnWriter {
  let name: String
  /// `ts` (microseconds since 1970), `date` (days since 1970) or `plain`.
  let kind: String
  private(set) var text = ""
  private var logical: duckdb_logical_type?
  private let write: (UnsafeMutableRawPointer, Int) -> String

  init(_ result: inout duckdb_result, _ index: UInt64) throws {
    name = String(cString: duckdb_column_name(&result, index))
    let type = duckdb_column_type(&result, index)
    logical = duckdb_column_logical_type(&result, index)
    switch type {
    case DUCKDB_TYPE_TIMESTAMP, DUCKDB_TYPE_TIMESTAMP_TZ: kind = "ts"
    case DUCKDB_TYPE_DATE: kind = "date"
    default: kind = "plain"
    }
    func integer<T: FixedWidthInteger>(_: T.Type) -> (UnsafeMutableRawPointer, Int) -> String {
      { data, row in String(data.assumingMemoryBound(to: T.self)[row]) }
    }
    switch type {
    case DUCKDB_TYPE_BOOLEAN: write = { $0.assumingMemoryBound(to: Bool.self)[$1] ? "true" : "false" }
    case DUCKDB_TYPE_TINYINT: write = integer(Int8.self)
    case DUCKDB_TYPE_SMALLINT: write = integer(Int16.self)
    case DUCKDB_TYPE_INTEGER, DUCKDB_TYPE_DATE: write = integer(Int32.self)
    case DUCKDB_TYPE_BIGINT, DUCKDB_TYPE_TIMESTAMP, DUCKDB_TYPE_TIMESTAMP_TZ: write = integer(Int64.self)
    case DUCKDB_TYPE_UTINYINT: write = integer(UInt8.self)
    case DUCKDB_TYPE_USMALLINT: write = integer(UInt16.self)
    case DUCKDB_TYPE_UINTEGER: write = integer(UInt32.self)
    case DUCKDB_TYPE_UBIGINT: write = integer(UInt64.self)
    case DUCKDB_TYPE_HUGEINT:
      write = { JSONText.number(duckdb_hugeint_to_double($0.assumingMemoryBound(to: duckdb_hugeint.self)[$1])) }
    case DUCKDB_TYPE_FLOAT: write = { JSONText.number(Double($0.assumingMemoryBound(to: Float.self)[$1])) }
    case DUCKDB_TYPE_DOUBLE: write = { JSONText.number($0.assumingMemoryBound(to: Double.self)[$1]) }
    case DUCKDB_TYPE_VARCHAR:
      write = { data, row in
        var value = data.assumingMemoryBound(to: duckdb_string_t.self)[row]
        let length = Int(duckdb_string_t_length(value))
        // short strings are stored inside `value` itself: read them while it is alive
        let string = withUnsafeMutablePointer(to: &value) { pointer in
          UnsafeRawBufferPointer(start: duckdb_string_t_data(pointer), count: length)
            .withMemoryRebound(to: UInt8.self) { String(decoding: $0, as: UTF8.self) }
        }
        return JSONText.quoted(string)
      }
    case DUCKDB_TYPE_DECIMAL:
      let scale = pow(10.0, Double(duckdb_decimal_scale(logical)))
      switch duckdb_decimal_internal_type(logical) {
      case DUCKDB_TYPE_SMALLINT:
        write = { JSONText.number(Double($0.assumingMemoryBound(to: Int16.self)[$1]) / scale) }
      case DUCKDB_TYPE_INTEGER:
        write = { JSONText.number(Double($0.assumingMemoryBound(to: Int32.self)[$1]) / scale) }
      case DUCKDB_TYPE_BIGINT:
        write = { JSONText.number(Double($0.assumingMemoryBound(to: Int64.self)[$1]) / scale) }
      default:
        write = {
          JSONText.number(duckdb_hugeint_to_double($0.assumingMemoryBound(to: duckdb_hugeint.self)[$1]) / scale)
        }
      }
    default:
      duckdb_destroy_logical_type(&logical)
      throw DatabaseError(message: "Column \(name) has a type the app does not read (\(type.rawValue))")
    }
  }

  mutating func append(_ vector: duckdb_vector?, _ size: UInt64) {
    guard let data = duckdb_vector_get_data(vector) else { return }
    let validity = duckdb_vector_get_validity(vector) // nil: no NULL in this chunk
    for row in 0..<Int(size) {
      if !text.isEmpty { text += "," }
      let valid = validity == nil || duckdb_validity_row_is_valid(validity, UInt64(row))
      text += valid ? write(data, row) : "null"
    }
  }

  mutating func close() { duckdb_destroy_logical_type(&logical) }
}

enum JSONText {
  /// The shortest text that reads back as the same number; JSON has no NaN or infinity.
  static func number(_ value: Double) -> String { value.isFinite ? "\(value)" : "null" }

  static func quoted(_ text: String) -> String {
    var out = "\""
    for scalar in text.unicodeScalars {
      switch scalar {
      case "\"": out += "\\\""
      case "\\": out += "\\\\"
      case _ where scalar.value < 0x20: out += String(format: "\\u%04x", scalar.value)
      default: out.unicodeScalars.append(scalar)
      }
    }
    return out + "\""
  }
}
