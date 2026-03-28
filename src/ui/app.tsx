import { render } from 'preact'
import { DashboardShell } from '@yellatech/engine/ui'
import { createConduitDashboardConfig } from './dashboard-plugin'
import './styles.css'

function App() {
  return <DashboardShell config={createConduitDashboardConfig()} />
}

render(<App />, document.getElementById('app')!)
