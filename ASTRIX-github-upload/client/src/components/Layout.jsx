import { useState } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { getShareOrigin, openExternal } from '../api.js'
import {
  LayoutDashboard, PlusCircle, ListChecks, Users, Radio, Trophy, Settings,
  Menu, X, ExternalLink,
} from 'lucide-react'
import { CreatorIcon } from './AppIcon.jsx'

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/quizzes/new', label: 'Create Quiz', icon: PlusCircle },
  { to: '/quizzes', label: 'Manage Quizzes', icon: ListChecks },
  { to: '/participants', label: 'Participants', icon: Users },
  { to: '/host', label: 'Live Hosting', icon: Radio },
  { to: '/results', label: 'Results & Leaderboard', icon: Trophy },
  { to: '/settings', label: 'Settings', icon: Settings },
]

export default function Layout({ children }) {
  const [open, setOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const current = NAV.find((item) => (item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)))

  return (
    <div className="app-shell">
      {open && <div className="sidebar-scrim" onClick={() => setOpen(false)} />}
      <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
        <div className="brand" onClick={() => { navigate('/'); setOpen(false) }}>
          <div className="brand-mark"><CreatorIcon size={26} /></div>
          <div>
            <div className="brand-name">AST RIX</div>
            <div className="brand-sub">CREATOR APP</div>
          </div>
          <button className="icon-btn sidebar-close" onClick={(event) => { event.stopPropagation(); setOpen(false) }} aria-label="Close menu">
            <X size={20} />
          </button>
        </div>

        <nav className="nav-list">
          <div className="nav-caption">WORKSPACE</div>
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              onClick={() => setOpen(false)}
            >
              <item.icon size={19} strokeWidth={1.9} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-foot">
          <div className="sidebar-tip">
            <div className="tip-icon">⚡</div>
            <div>
              <strong>Speed wins.</strong>
              <p>First correct answer takes 100% of the points.</p>
            </div>
          </div>
          <button className="nav-item nav-exit" onClick={() => openExternal(`${getShareOrigin()}/join.html`)}>
            <ExternalLink size={18} />
            <span>Open Player App</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu size={22} />
          </button>
          <div className="topbar-title">{current?.label || 'AST RIX'}</div>
          <div className="topbar-right">
            <span className="live-dot" />
            <span className="topbar-status">Server connected</span>
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  )
}
