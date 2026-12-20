import { SourceNote } from '@frontend/components/SourceNote'
import { FaultCount } from '@frontend/components/FaultCount'
import { t, tr, useLang } from '@frontend/i18n'
import { useEffect, type ReactNode } from 'react'
import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom'
import { useObdTrips, useOverview } from '@frontend/api/hooks'
import { DateRangeBar } from '@frontend/components/DateRangeBar'
import { ModelGate } from '@frontend/components/ModelGate'
import { ModelSwitcher } from '@frontend/components/ModelSwitcher'
import { RangeNavLink } from '@frontend/components/RangeLink'
import { ThemeCycleButton } from '@frontend/components/ThemeToggle'
import { unitsKey, useUnits } from '@frontend/units'
import Alerts from '@frontend/pages/Alerts'
import Diagnostics from '@frontend/pages/Diagnostics'
import Compare from '@frontend/pages/Compare'
import Faults from '@frontend/pages/Faults'
import DataHealth from '@frontend/pages/DataHealth'
import DayPage from '@frontend/pages/Day'
import ReportPage from '@frontend/pages/Report'
import Garage from '@frontend/pages/Garage'
import OverviewPage from '@frontend/pages/Overview'
import Status from '@frontend/pages/Status'
import Trends from '@frontend/pages/Trends'
import Trips from '@frontend/pages/Trips'
import Warnings from '@frontend/pages/Warnings'
import { homePath, isLogsOnly, isPageHidden, isPageOff } from '@frontend/lib'
import { useCurrentModel } from '@frontend/model'
import { useRangeSearch, useRestoreSavedRange } from '@frontend/range'
import DataScreen from './DataScreen'
import SummaryGate from './SummaryGate'
import { useController, useData } from './data'
import { applyUpdate, usePwa } from './pwa'

// Pages about a period get the date-range bar (same list as the Mac app)
const PERIOD_PAGES = ['/', '/trends', '/warnings', '/faults', '/status', '/health', '/report']

function More({ hidden, logsOnly, reports, canCompare, severalCars, trips }: { hidden: readonly string[] | undefined; logsOnly: boolean; reports: boolean; canCompare: boolean; severalCars: boolean; trips: boolean }) {
  const link = (to: string, label: string) => (isPageOff(to, hidden, logsOnly, reports) ? null : <RangeNavLink to={to}>{label}</RangeNavLink>)
  return (
    <>
      <div className="page-head"><h1>{t('page.more')}</h1></div>
      <nav className="more-list" aria-label={t('nav.morePages')}>
        {link('/warnings', t('nav.warnings'))}
        {link('/status', t('nav.status'))}
        {severalCars && <RangeNavLink to="/garage">{t('nav.garage')}</RangeNavLink>}
        {canCompare && link('/compare', t('nav.compare'))}
        {link('/diagnostics', t('nav.diagnostics'))}
        <RangeNavLink to="/day">{t('nav.day')}</RangeNavLink>
        {trips && !logsOnly && <RangeNavLink to="/trips">{t('nav.trips')}</RangeNavLink>}
        {link('/report', t('nav.reportLong'))}
        <RangeNavLink to="/health">{t('nav.health')}</RangeNavLink>
        <NavLink to="/data">{t('nav.data')}</NavLink>
      </nav>
    </>
  )
}

function Ready() {
  const overview = useOverview()
  const trips = useObdTrips() // the Trips page shows once the car has a trip log (M74)
  const { pathname } = useLocation()
  const search = useRangeSearch()
  const { model, models } = useCurrentModel()
  useRestoreSavedRange()
  // Compare works with two cars, or (one car is enough) with two periods of one car; both need the Trends data
  const canCompare = models.filter((m) => m.has_data && !isLogsOnly(m) && !isPageHidden('/trends', m.hidden_pages)).length >= 1
  const o = overview.data
  const hidden = model?.hidden_pages
  const logsOnly = isLogsOnly(model) // a car known only from its trip logs (M75): Trips takes the first tab
  const reports = !!model?.diag_reports // ... and Diagnostics is there once a report is loaded (M83)
  const tab = (to: string, label: ReactNode) =>
    isPageOff(to, hidden, logsOnly, reports) ? null : <RangeNavLink to={to} end={to === '/'}>{label}</RangeNavLink>
  // a page the model hides sends you to the overview (Trips for a car known only from its logs) instead of showing nothing
  const page = (path: string, element: ReactNode) => (
    <Route path={path} element={isPageOff(path, hidden, logsOnly, reports) ? <Navigate to={{ pathname: homePath(logsOnly), search }} replace /> : element} />
  )
  const moreActive = ['/more', '/warnings', '/status', '/diagnostics', '/compare', '/garage', '/health', '/day', ...(logsOnly ? [] : ['/trips']), '/report', '/data'].includes(pathname)
  const [units] = useUnits() // pages are drawn again when the units change
  const [lang] = useLang() // ... and when the language does
  return (
    <div className="m-shell">
      <main className="main">
        <div className="m-model"><ModelSwitcher /></div>
        {PERIOD_PAGES.includes(pathname) && !logsOnly && <DateRangeBar />}
        <SourceNote />
        <ModelGate>
          <Routes key={`${unitsKey(units)}|${lang}`}>
            {page('/', <OverviewPage />)}
            {page('/trends', <Trends />)}
            {page('/alerts', <Alerts />)}
            {page('/faults', <Faults />)}
            {page('/warnings', <Warnings />)}
            {page('/status', <Status />)}
            {page('/diagnostics', <Diagnostics />)}
            {page('/compare', <SummaryGate><Compare /></SummaryGate>)}
            <Route path="/garage" element={<SummaryGate><Garage /></SummaryGate>} />
            <Route path="/day" element={<DayPage />} />
            <Route path="/trips" element={<Trips />} />
            {page('/report', <ReportPage />)}
            <Route path="/health" element={<DataHealth />} />
            <Route path="/data" element={<DataScreen />} />
            <Route path="/more" element={<More hidden={hidden} logsOnly={logsOnly} reports={reports} canCompare={canCompare} severalCars={models.filter((m) => m.has_data).length >= 1} trips={(trips.data?.trips.length ?? 0) > 0} />} />
            <Route path="*" element={<div className="state">{t('page.notFound')}</div>} />
          </Routes>
        </ModelGate>
      </main>
      <nav className="tabbar" aria-label={t('nav.main')}>
        {logsOnly && tab('/trips', t('nav.trips'))}
        {tab('/', t('nav.overview'))}
        {tab('/trends', t('nav.trends'))}
        {tab('/alerts', <>{t('nav.alerts')}{o && o.alerts_new > 0 && <span className="count">{o.alerts_new}</span>}</>)}
        {tab('/faults', <>{t('nav.faults')}<FaultCount o={o} /></>)}
        <NavLink to="/more" className={moreActive ? 'active' : undefined}>{t('nav.more')}</NavLink>
        <ThemeCycleButton className="tab-theme" />
      </nav>
    </div>
  )
}

function UpdateBanner() {
  const { updateReady } = usePwa()
  if (!updateReady) return null
  return (
    <div className="update-banner" role="status">
      {tr('A new version of the app is ready.')}
      <button type="button" className="button primary" onClick={applyUpdate}>{tr('Update')}</button>
    </div>
  )
}

/**
 * The address decides which model is shown (`?model=`, none = the one loaded): when it names another stored
 * model, that pack is loaded into the engine. Importing a pack never changes the address, so the two
 * cannot disagree for long.
 */
function useFollowTheAddress() {
  const controller = useController()
  const { status, current, preparing } = useData()
  const { model } = useCurrentModel()
  useEffect(() => {
    // not while the comparison is being prepared: the engine passes through the other cars on purpose
    if (status === 'ready' && !preparing && model && model.id !== current) void controller.switchTo(model.id)
  }, [controller, status, current, preparing, model])
}

export default function MobileApp() {
  const { status } = useData()
  useFollowTheAddress()
  return (
    <>
      <UpdateBanner />
      {status !== 'ready' ? (
        <div className="m-shell">
          <main className="main"><DataScreen /></main>
        </div>
      ) : (
        <Ready />
      )}
    </>
  )
}
