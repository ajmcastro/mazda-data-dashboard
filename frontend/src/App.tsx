import { SourceNote } from './components/SourceNote'
import { useEffect, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { useObdTrips, useOverview, useWritable } from './api/hooks'
import { DateRangeBar } from './components/DateRangeBar'
import { LangControl } from './components/LangControl'
import { t, tr, useLang } from './i18n'
import { ThemeToggle } from './components/ThemeToggle'
import { UnitsControl } from './components/UnitsControl'
import { unitsKey, useUnits } from './units'
import { RangeNavLink as NavLink } from './components/RangeLink'
import { ModelGate } from './components/ModelGate'
import { ModelSwitcher } from './components/ModelSwitcher'
import { homePath, isLogsOnly, isPageHidden, isPageOff, shortModelName } from './lib'
import { useCurrentModel, useRestoreSavedModel } from './model'
import { useRangeSearch, useRestoreSavedRange } from './range'
import Alerts from './pages/Alerts'
import Compare from './pages/Compare'
import Diagnostics from './pages/Diagnostics'
import Faults from './pages/Faults'
import Garage from './pages/Garage'
import DataHealth from './pages/DataHealth'
import DayPage from './pages/Day'
import ImportPage from './pages/Import'
import ReportPage from './pages/Report'
import OverviewPage from './pages/Overview'
import Status from './pages/Status'
import Trends from './pages/Trends'
import Trips from './pages/Trips'
import Warnings from './pages/Warnings'

function Logo() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <path d="M5 23a11 11 0 1 1 22 0" fill="none" stroke="var(--accent)" strokeWidth="3" strokeLinecap="round" />
      <path d="M16 23l5.5-9" stroke="var(--text)" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="16" cy="23" r="2.2" fill="var(--text)" />
    </svg>
  )
}

// Pages about a period get the date-range bar; alerts and the diagnostic-tool report are not
// tied to a period.
const PERIOD_PAGES = ['/', '/trends', '/warnings', '/faults', '/status', '/health', '/report']

export default function App() {
  const overview = useOverview()
  const { pathname } = useLocation()
  const search = useRangeSearch()
  const { id, name, model, models } = useCurrentModel()
  useRestoreSavedRange(useRestoreSavedModel())
  useEffect(() => {
    document.title = `${shortModelName(name)} · Mazda Data Dashboard`
  }, [name])
  const o = overview.data
  const hidden = model?.hidden_pages
  const logsOnly = isLogsOnly(model) // a car known only from its trip logs (M75) shows only the pages that have something
  // Compare: two cars that have data, or (one car is enough) two periods of one car; both need the Trends data
  const comparable = models.filter((m) => m.has_data && !isLogsOnly(m) && !isPageHidden('/trends', m.hidden_pages)).length
  const withData = models.filter((m) => m.has_data).length
  const nav = (to: string, label: ReactNode) =>
    isPageOff(to, hidden, logsOnly, model?.diag_reports) ? null : (
      <NavLink to={to} end={to === '/'}>{label}</NavLink>
    )
  // a page the model hides sends you to the overview (Trips for a car known only from its logs) instead of showing nothing
  const page = (path: string, element: ReactNode) => (
    <Route
      path={path}
      element={isPageOff(path, hidden, logsOnly, model?.diag_reports) ? <Navigate to={{ pathname: homePath(logsOnly), search }} replace /> : element}
    />
  )
  const [units] = useUnits()
  const [lang] = useLang() // the pages are drawn again in the other language
  const writable = useWritable()
  const trips = useObdTrips().data?.trips.length ?? 0 // the Trips page shows once the car has a trip log (M74)
  return (
    <div className="shell">
      <aside className="rail">
        <div className="brand">
          <Logo />
          <div>
            {shortModelName(name)}
            <small>{tr('TELEMETRY')}</small>
          </div>
        </div>
        <ModelSwitcher />
        <nav className="nav" aria-label={t('nav.main')}>
          {nav('/', t('nav.overview'))}
          {nav('/trends', t('nav.trends'))}
          {comparable >= 1 && nav('/compare', t('nav.compare'))}
          {nav('/alerts', <>{t('nav.alerts')}{o && o.alerts_new > 0 && <span className="count">{o.alerts_new}</span>}</>)}
          {nav('/warnings', t('nav.warnings'))}
          {nav('/faults', <>{t('nav.faults')}{o && o.active_faults > 0 && <span className="count">{o.active_faults}</span>}</>)}
          {nav('/status', t('nav.status'))}
          {nav('/diagnostics', t('nav.diagnostics'))}
          {withData >= 1 && nav('/garage', t('nav.garage'))}
          {nav('/day', t('nav.day'))}
          {trips > 0 && nav('/trips', t('nav.trips'))}
          {nav('/report', t('nav.report'))}
          {nav('/health', t('nav.health'))}
          {writable && nav('/import', t('nav.import'))}
        </nav>
        <div className="rail-foot">
          <UnitsControl />
          <LangControl />
          <ThemeToggle />
          {o?.vin && <div className="vin">VIN …{o.vin.slice(-6)}</div>}
        </div>
      </aside>
      <main className="main">
        {PERIOD_PAGES.includes(pathname) && !logsOnly && <DateRangeBar />}
        <SourceNote />
        <ModelGate>
          {/* keyed by the model: everything a page remembers (a chosen fault, a flag) belongs to one model */}
          {/* remounted for another car and for other units, so no page keeps a figure of the old ones */}
          <Routes key={`${id}|${unitsKey(units)}|${lang}`}>
            {page('/', <OverviewPage />)}
            {page('/trends', <Trends />)}
            {page('/compare', <Compare />)}
            {page('/alerts', <Alerts />)}
            {page('/warnings', <Warnings />)}
            {page('/faults', <Faults />)}
            {page('/status', <Status />)}
            {page('/diagnostics', <Diagnostics />)}
            <Route path="/garage" element={<Garage />} />
            <Route path="/day" element={<DayPage />} />
            <Route path="/trips" element={<Trips />} />
            <Route path="/health" element={<DataHealth />} />
            <Route path="/import" element={<ImportPage />} />
            {page('/report', <ReportPage />)}
            <Route path="*" element={<div className="state">{t('page.notFound')}</div>} />
          </Routes>
        </ModelGate>
      </main>
    </div>
  )
}
