import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import Navbar, { getInitials, ROLE_LABELS } from '../components/Navbar'
import Modal from '../components/Modal'
import AccountSettings from '../components/AccountSettings'
import { usePermissions } from '../context/PermissionContext'
import { ActiveTabContext } from '../hooks/useTabRefresh'
import { useMediaQuery, PHONE_QUERY } from '../hooks/useMediaQuery'
import Overview        from '../components/dashboard/Overview'
import BranchDashboard from '../components/dashboard/BranchDashboard'
import Products        from '../components/dashboard/Products'
import ProductCategories from '../components/dashboard/ProductCategories'
import Inventory       from '../components/dashboard/Inventory'
import Customers       from '../components/dashboard/Customers'
import Suppliers       from '../components/dashboard/Suppliers'
import SalesHistory    from '../components/dashboard/SalesHistory'
import CreditBook      from '../components/dashboard/CreditBook'
import Reports         from '../components/dashboard/Reports'
import Users           from '../components/dashboard/Users'
import AllExpenses     from '../components/dashboard/AllExpenses'
import ExpenseCategories from '../components/dashboard/ExpenseCategories'
import Branches        from '../components/dashboard/Branches'
import Warehouses      from '../components/dashboard/Warehouses'
import PurchaseReceive from '../components/dashboard/PurchaseReceive'
import PurchaseHistory from '../components/dashboard/PurchaseHistory'
import CreateTransfer  from '../components/dashboard/CreateTransfer'
import Transfers       from '../components/dashboard/Transfers'
import Settings from '../components/dashboard/Settings'
import AuditLogs from '../components/dashboard/AuditLogs'
import Overhead from '../components/dashboard/Overhead'
import Shipping from '../components/dashboard/Shipping'
import Salaries from '../components/dashboard/Salaries'
import { OPEN_TAB_EVENT } from '../components/NotificationBell'
import { useAuth } from '../context/AuthContext'
import {
  LayoutDashboard, Package2, Boxes, Users as UsersIcon,
  Receipt, BarChart3, UserCog, Menu, ChevronDown, ChevronRight,
  Truck, DollarSign, PlusCircle, Tag, FileText, TrendingUp,
  AlertTriangle, Warehouse, List, Printer, GitBranch, ArrowRightLeft,
  ShoppingCart, Settings as SettingsIcon, LogOut, ClipboardList, History, PackagePlus,
  Layers, ShieldCheck, PieChart, Wallet, CalendarCheck, Banknote, Target,
} from 'lucide-react'

const SIDEBAR = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard, perm: 'dashboard.view' },
  { key: 'branch-dashboard', label: 'Branch Dashboard', icon: Target, perm: 'branch_dashboard.view' },
  {
    label: 'Products', icon: Package2, perm: 'products.view',
    children: [
      { key: 'products-all',        label: 'Products',       icon: List },
      { key: 'products-create',     label: 'Create Product', icon: PlusCircle, perm: 'products.create' },
      { key: 'products-labels',     label: 'Print Labels',   icon: Printer },
      { key: 'products-categories', label: 'Categories',     icon: Tag },
    ],
  },
  { key: 'inventory',  label: 'Inventory',  icon: Boxes,           perm: 'inventory.view' },
  { key: 'transfers',  label: 'Transfers',  icon: ArrowRightLeft,  perm: 'transfers.view' },
  {
    label: 'Sales', icon: Receipt, perm: 'sales.view',
    children: [
      { key: 'sales', label: 'Sales History', icon: Receipt },
      { key: 'sales-credit', label: 'Partially paid', icon: Wallet },
      { key: 'sales-pos', label: 'Point of Sale', icon: ShoppingCart, href: '/cashier', perm: 'pos.access' },
    ],
  },
  { key: 'branches',   label: 'Branches',   icon: GitBranch, perm: 'branches.view' },
  { key: 'warehouses', label: 'Warehouses', icon: Warehouse, perm: 'warehouses.view' },
  {
    label: 'Purchase', icon: ClipboardList, perm: 'purchases.view',
    children: [
      { key: 'purchase-receive', label: 'Receive stock', icon: PackagePlus, perm: 'purchases.receive' },
      { key: 'purchase-history', label: 'Receipt history', icon: History, perm: 'purchases.view' },
    ],
  },
  {
    label: 'Expenses', icon: DollarSign, perm: 'expenses.view',
    children: [
      { key: 'expenses-overhead',   label: 'Overhead & Budget',  icon: PieChart, perm: 'overhead.view' },
      { key: 'expenses-all',        label: 'All Expenses',       icon: FileText },
      { key: 'expenses-create',     label: 'Create Expense',     icon: PlusCircle, perm: 'expenses.create' },
      { key: 'expenses-categories', label: 'Expense Categories', icon: Tag, perm: 'expense_categories.manage' },
    ],
  },
  {
    label: 'Shipping', icon: Truck, perm: 'shipping.view',
    children: [
      { key: 'shipping-history',  label: 'Shipping History',  icon: Truck },
      { key: 'shipping-expenses', label: 'Shipping Expenses', icon: Wallet },
    ],
  },
  {
    label: 'Salaries', icon: Banknote, perm: 'salaries.view',
    children: [
      { key: 'salaries-sheet',   label: 'Salary Sheet', icon: UsersIcon },
      { key: 'salaries-payouts', label: 'Payouts',      icon: CalendarCheck },
    ],
  },
  {
    label: 'People', icon: UsersIcon, perm: ['customers.view', 'customers.create', 'suppliers.view', 'users.view'],
    children: [
      // Adding customers is its own permission, so a sales assistant can add without seeing the list
      { key: 'customers', label: 'Customers', icon: UsersIcon, perm: ['customers.view', 'customers.create'] },
      { key: 'suppliers', label: 'Suppliers', icon: Truck,      perm: 'suppliers.view' },
      { key: 'users',     label: 'Users',     icon: UserCog,    perm: 'users.view' },
    ],
  },
  {
    label: 'Reports', icon: BarChart3, perm: 'reports.view',
    children: [
      { key: 'report-payments',    label: 'Payments',      icon: DollarSign },
      { key: 'report-sales',       label: 'Sales Report',  icon: Receipt },
      { key: 'report-profit-loss', label: 'Profit & Loss', icon: TrendingUp },
      { key: 'report-expenses',    label: 'Expenses',      icon: Wallet, perm: 'expenses.view' },
      { key: 'report-shipping',    label: 'Shipping',      icon: Truck, perm: 'shipping.view' },
      { key: 'report-stock',       label: 'Stock Alerts',  icon: AlertTriangle },
      { key: 'report-users',       label: 'User Report',   icon: UserCog },
      { key: 'report-warehouse',   label: 'Warehouse',     icon: Warehouse },
      { key: 'report-branches',    label: 'Branches',      icon: GitBranch },
    ],
  },
  { key: 'settings', label: 'Settings', icon: SettingsIcon, perm: 'settings.access' },
  { key: 'audit-logs', label: 'Audit Logs', icon: ShieldCheck, adminOnly: true },
]

// A phone tab bar holds at most this many tabs. Users who can see more
// sidebar items than this keep the drawer sidebar instead.
const MAX_PHONE_TABS = 5

const REPORT_MAP = {
  'report-payments':    'payments',
  'report-sales':       'sales-report',
  'report-profit-loss': 'profit-loss',
  'report-expenses':    'expenses-report',
  'report-shipping':    'shipping-report',
  'report-stock':       'stock-alerts',
  'report-users':       'user-report',
  'report-warehouse':   'warehouse-report',
  'report-branches':    'branches-report',
}

// Maps tab keys to their component. Products has multiple modes sharing the same
// component, so those are handled specially below.
const TAB_COMPONENTS = {
  'overview':            () => <Overview />,
  'branch-dashboard':    () => <BranchDashboard />,
  'products-parents':    () => <Products mode="parents" />,
  'products-all':        () => <Products mode="all" />,
  'products-create':     () => <Products mode="create" />,
  'products-labels':     () => <Products mode="labels" />,
  'products-categories': () => <ProductCategories />,
  'inventory':           () => <Inventory />,
  'customers':           () => <Customers />,
  'suppliers':           () => <Suppliers />,
  'sales':               () => <SalesHistory />,
  'sales-credit':        () => <CreditBook />,
  'users':               () => <Users />,
  'expenses-all':        () => <AllExpenses />,
  'expenses-create':     () => <AllExpenses />,
  'expenses-categories': () => <ExpenseCategories />,
  'expenses-overhead':   () => <Overhead />,
  'shipping-history':    () => <Shipping view="history" />,
  'shipping-expenses':   () => <Shipping view="expenses" />,
  'salaries-sheet':      () => <Salaries view="sheet" />,
  'salaries-payouts':    () => <Salaries view="payouts" />,
  'branches':            () => <Branches />,
  'warehouses':          () => <Warehouses />,
  'purchase-receive':    () => <PurchaseReceive />,
  'purchase-history':    () => <PurchaseHistory />,
  'transfers':           () => <Transfers />,
  'create-transfer':     () => <CreateTransfer />,
  'settings':            () => <Settings />,
  'audit-logs':          () => <AuditLogs />,
}

function KeepAlive({ active, visited, hidden }) {
  return (
    <>
      {[...visited].filter(key => !hidden.has(key)).map(key => {
        const factory = TAB_COMPONENTS[key] || (REPORT_MAP[key] ? () => <Reports subSection={REPORT_MAP[key]} /> : null)
        if (!factory) return null
        return (
          <div key={key} style={{ display: key === active ? 'block' : 'none' }}>
            {factory()}
          </div>
        )
      })}
    </>
  )
}

export default function Dashboard() {
  const { can, loading: permsLoading } = usePermissions()
  const canAny = (perm) => (Array.isArray(perm) ? perm.some(can) : can(perm))
  const { user, logout } = useAuth()
  const routerNavigate = useNavigate()
  const [active, setActive] = useState('overview')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const location = useLocation()
  const [expanded, setExpanded] = useState({ Products: true, Purchase: false, Sales: true, People: false, Reports: false, Expenses: false, Shipping: false, Salaries: false })
  const [visited, setVisited] = useState(() => new Set(['overview']))
  const [sheetGroup, setSheetGroup] = useState(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const accountMenuRef = useRef(null)
  const isPhone = useMediaQuery(PHONE_QUERY)

  // Notifications open a tab: directly while here, or via router state from another page.
  useEffect(() => {
    const onOpen = (e) => openTab(e.detail)
    window.addEventListener(OPEN_TAB_EVENT, onOpen)
    if (location.state?.tab) openTab(location.state.tab)
    return () => window.removeEventListener(OPEN_TAB_EVENT, onOpen)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!accountMenuOpen) return
    const onDown = (e) => { if (!accountMenuRef.current?.contains(e.target)) setAccountMenuOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setAccountMenuOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [accountMenuOpen])

  useEffect(() => { if (!sidebarOpen) setAccountMenuOpen(false) }, [sidebarOpen])

  function handleLogout() { logout(); routerNavigate('/login') }

  function openTab(key) {
    const group = SIDEBAR.find((g) => g.children?.some((c) => c.key === key))
    if (group) setExpanded((e) => ({ ...e, [group.label]: true }))
    navigate(key)
  }

  function toggleGroup(label) {
    setExpanded(e => ({ ...e, [label]: !e[label] }))
  }

  function navigate(key) {
    setActive(key)
    setSidebarOpen(false)
    setVisited(prev => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }

  function isVisible(item) {
    if (item.adminOnly) return user?.role === 'ADMIN'
    if (item.perm) return canAny(item.perm)
    return true
  }

  const visibleChildrenOf = (item) => item.children.filter(c => !c.perm || canAny(c.perm))
  const menuItems = SIDEBAR.filter(isVisible)

  // Phones: a short menu becomes a bottom tab bar. The personal settings
  // sheet joins it as its own tab when there is room; otherwise it stays
  // behind the header avatar.
  const useTabs = isPhone && menuItems.length <= MAX_PHONE_TABS
  const accountInTabs = useTabs && menuItems.length < MAX_PHONE_TABS
  // The app-wide Settings page may already hold a tab called "Settings".
  const accountPlacement = useTabs ? (accountInTabs ? 'tabs' : 'header') : 'drawer'
  const accountLabel = menuItems.some(i => i.key === 'settings') ? 'Account' : 'Settings'

  function openPhoneTab(item) {
    if (!item.children) return navigate(item.key)
    const children = visibleChildrenOf(item)
    if (children.length === 1 && !children[0].href) return navigate(children[0].key)
    setSheetGroup(item)
  }

  const sheetChildren = sheetGroup ? visibleChildrenOf(sheetGroup) : []

  // Overview is the default tab, but it is a permission of its own. Someone
  // without it (say, given only the Branch Dashboard) starts on their first tab.
  const canOverview = can('dashboard.view')
  const hiddenTabs = canOverview ? new Set() : new Set(['overview'])
  const firstTab = menuItems
    .flatMap(item => (item.children ? visibleChildrenOf(item).filter(c => !c.href) : [item]))
    .find(item => item.key !== 'overview')?.key
  useEffect(() => {
    if (!permsLoading && active === 'overview' && !canOverview && firstTab) openTab(firstTab)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [permsLoading, canOverview, firstTab, active])

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)' }}>
      <Navbar accountPlacement={accountPlacement} extra={!useTabs &&
        <button className="btn btn-ghost btn-sm btn-icon nav-menu-btn" onClick={() => setSidebarOpen(o => !o)} aria-label="Toggle menu">
          <Menu size={18} strokeWidth={2} />
        </button>
      } />
      <div className={`dashboard-layout${useTabs ? ' dashboard-layout--tabbed' : ''}`}>
        {!useTabs && (
          <>
          <div className={`sidebar-overlay${sidebarOpen ? ' mobile-open' : ''}`} onClick={() => setSidebarOpen(false)} />

          <aside className={`sidebar${sidebarOpen ? ' mobile-open' : ''}`}>
            <div className="sidebar-section-label" style={{ marginTop: 4 }}>Menu</div>
            <ul className="sidebar-menu">
              {menuItems.map(item => {
                if (!item.children) {
                  const Icon = item.icon
                  return (
                    <li key={item.key}>
                      <a href="#" className={active === item.key ? 'active' : ''}
                        onClick={e => { e.preventDefault(); navigate(item.key) }}>
                        <Icon size={16} className="sidebar-icon" strokeWidth={active === item.key ? 2.2 : 1.8} />
                        {item.label}
                      </a>
                    </li>
                  )
                }

                // Group with children
                const Icon = item.icon
                const isOpen = expanded[item.label]
                const visibleChildren = visibleChildrenOf(item)
                const isChildActive = visibleChildren.some(c => c.key === active)

                return (
                  <li key={item.label}>
                    <a href="#" className={`sidebar-group${isChildActive ? ' active' : ''}`}
                      onClick={e => { e.preventDefault(); toggleGroup(item.label) }}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <Icon size={16} className="sidebar-icon" strokeWidth={1.8} />
                        {item.label}
                      </span>
                      {isOpen ? <ChevronDown size={13} strokeWidth={2} /> : <ChevronRight size={13} strokeWidth={2} />}
                    </a>
                    {isOpen && (
                      <ul className="sidebar-submenu">
                        {visibleChildren.map(child => {
                          const CIcon = child.icon
                          if (child.href) {
                            return (
                              <li key={child.key}>
                                <Link to={child.href} className="" onClick={() => setSidebarOpen(false)}>
                                  <CIcon size={14} className="sidebar-icon" strokeWidth={1.8} />
                                  {child.label}
                                </Link>
                              </li>
                            )
                          }
                          return (
                            <li key={child.key}>
                              <a href="#" className={active === child.key ? 'active' : ''}
                                onClick={e => { e.preventDefault(); navigate(child.key) }}>
                                <CIcon size={14} className="sidebar-icon" strokeWidth={active === child.key ? 2.2 : 1.8} />
                                {child.label}
                              </a>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>

            {/* On phones the drawer holds the account; the header avatar only identifies.
                Tapping it opens a small menu with My settings and a quick sign out. */}
            {isPhone && (
              <div className="sidebar-account-wrap" ref={accountMenuRef}>
                {accountMenuOpen && (
                  <div className="sidebar-account-menu" role="menu">
                    <button type="button" role="menuitem"
                      onClick={() => { setAccountMenuOpen(false); setSidebarOpen(false); setAccountOpen(true) }}>
                      <SettingsIcon size={17} strokeWidth={2} />
                      My settings
                    </button>
                    <button type="button" role="menuitem" className="danger" onClick={handleLogout}>
                      <LogOut size={17} strokeWidth={2} />
                      Sign out
                    </button>
                  </div>
                )}
                <button type="button" className="sidebar-account"
                  aria-haspopup="menu" aria-expanded={accountMenuOpen}
                  onClick={() => setAccountMenuOpen(o => !o)}>
                  <span className="nav-avatar">{getInitials(user?.fullName)}</span>
                  <span className="sidebar-account-info">
                    <span className="sidebar-account-name">{user?.fullName}</span>
                    <span className="sidebar-account-role">{ROLE_LABELS[user?.role] ?? user?.role}</span>
                  </span>
                  <ChevronDown size={16} strokeWidth={2.2}
                    className={`sidebar-account-chevron${accountMenuOpen ? ' open' : ''}`} />
                </button>
              </div>
            )}
          </aside>
          </>
        )}

        <main className="dashboard-main">
          <ActiveTabContext.Provider value={active}>
            <KeepAlive active={active} visited={visited} hidden={hiddenTabs} />
          </ActiveTabContext.Provider>
        </main>
      </div>

      {useTabs && (
        <nav className="phone-tabbar" aria-label="Main menu">
          {menuItems.map(item => {
            const Icon = item.icon
            const isActive = item.children
              ? visibleChildrenOf(item).some(c => c.key === active)
              : item.key === active
            return (
              <button key={item.key ?? item.label} type="button"
                className={`phone-tab${isActive ? ' active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => openPhoneTab(item)}>
                <Icon size={21} strokeWidth={isActive ? 2.2 : 1.8} />
                <span className="phone-tab-label">{item.label}</span>
              </button>
            )
          })}
          {accountInTabs && (
            <button type="button" className="phone-tab" onClick={() => setAccountOpen(true)}>
              <span className="phone-tab-avatar">{getInitials(user?.fullName)}</span>
              <span className="phone-tab-label">{accountLabel}</span>
            </button>
          )}
        </nav>
      )}

      {sheetGroup && (
        <Modal title={sheetGroup.label} onClose={() => setSheetGroup(null)}>
          <ul className="sheet-menu">
            {sheetChildren.map(child => {
              const CIcon = child.icon
              const content = <><CIcon size={18} strokeWidth={1.9} />{child.label}<ChevronRight size={15} strokeWidth={2} className="sheet-menu-chevron" /></>
              return (
                <li key={child.key}>
                  {child.href
                    ? <Link to={child.href} onClick={() => setSheetGroup(null)}>{content}</Link>
                    : <button type="button" className={active === child.key ? 'active' : ''}
                        onClick={() => { setSheetGroup(null); navigate(child.key) }}>{content}</button>}
                </li>
              )
            })}
          </ul>
        </Modal>
      )}

      {accountOpen && <AccountSettings onClose={() => setAccountOpen(false)} />}
    </div>
  )
}
