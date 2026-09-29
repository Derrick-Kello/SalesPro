import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import Navbar from '../components/Navbar'
import { usePermissions } from '../context/PermissionContext'
import { ActiveTabContext } from '../hooks/useTabRefresh'
import Overview        from '../components/dashboard/Overview'
import Products        from '../components/dashboard/Products'
import ProductCategories from '../components/dashboard/ProductCategories'
import Inventory       from '../components/dashboard/Inventory'
import Customers       from '../components/dashboard/Customers'
import Suppliers       from '../components/dashboard/Suppliers'
import SalesHistory    from '../components/dashboard/SalesHistory'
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
  ShoppingCart, Settings as SettingsIcon, ClipboardList, History, PackagePlus,
  Layers, ShieldCheck, PieChart, Wallet, CalendarCheck, Banknote,
} from 'lucide-react'

const SIDEBAR = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard, perm: 'dashboard.view' },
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
    label: 'People', icon: UsersIcon, perm: 'customers.view',
    children: [
      { key: 'customers', label: 'Customers', icon: UsersIcon, perm: 'customers.view' },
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

const REPORT_MAP = {
  'report-payments':    'payments',
  'report-sales':       'sales-report',
  'report-profit-loss': 'profit-loss',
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
  'products-parents':    () => <Products mode="parents" />,
  'products-all':        () => <Products mode="all" />,
  'products-create':     () => <Products mode="create" />,
  'products-labels':     () => <Products mode="labels" />,
  'products-categories': () => <ProductCategories />,
  'inventory':           () => <Inventory />,
  'customers':           () => <Customers />,
  'suppliers':           () => <Suppliers />,
  'sales':               () => <SalesHistory />,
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

function KeepAlive({ active, visited }) {
  return (
    <>
      {[...visited].map(key => {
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
  const { can } = usePermissions()
  const { user } = useAuth()
  const [active, setActive] = useState('overview')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const location = useLocation()
  const [expanded, setExpanded] = useState({ Products: true, Purchase: false, Sales: true, People: false, Reports: false, Expenses: false, Shipping: false, Salaries: false })
  const [visited, setVisited] = useState(() => new Set(['overview']))

  // Notifications open a tab: directly while here, or via router state from another page.
  useEffect(() => {
    const onOpen = (e) => openTab(e.detail)
    window.addEventListener(OPEN_TAB_EVENT, onOpen)
    if (location.state?.tab) openTab(location.state.tab)
    return () => window.removeEventListener(OPEN_TAB_EVENT, onOpen)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
    if (item.perm) return can(item.perm)
    return true
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)' }}>
      <Navbar extra={
        <button className="btn btn-ghost btn-sm btn-icon nav-menu-btn" onClick={() => setSidebarOpen(o => !o)} aria-label="Toggle menu">
          <Menu size={18} strokeWidth={2} />
        </button>
      } />
      <div className="dashboard-layout">
        <div className={`sidebar-overlay${sidebarOpen ? ' mobile-open' : ''}`} onClick={() => setSidebarOpen(false)} />

        <aside className={`sidebar${sidebarOpen ? ' mobile-open' : ''}`}>
          <div className="sidebar-section-label" style={{ marginTop: 4 }}>Menu</div>
          <ul className="sidebar-menu">
            {SIDEBAR.filter(isVisible).map(item => {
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
              const visibleChildren = item.children.filter(c => !c.perm || can(c.perm))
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
        </aside>

        <main className="dashboard-main">
          <ActiveTabContext.Provider value={active}>
            <KeepAlive active={active} visited={visited} />
          </ActiveTabContext.Provider>
        </main>
      </div>
    </div>
  )
}
