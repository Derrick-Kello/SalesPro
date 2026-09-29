import { useEffect, useState, useRef } from 'react'
import { api } from '../../api/client'
import RefreshButton from '../RefreshButton'
import { useCurrency } from '../../context/CurrencyContext'
import { usePermissions } from '../../context/PermissionContext'
import { useAlert } from '../../context/AlertContext'
import Modal from '../Modal'
import { LoadingRow, SaveBtn } from '../LoadingRow'
import { useAsync } from '../../hooks/useAsync'
import { useTabRefresh } from '../../hooks/useTabRefresh'
import BarcodeDisplay from '../BarcodeDisplay'
import BarcodePrintSheet from '../BarcodePrintSheet'
import { Plus, Pencil, Trash2, Search, Barcode, FileDown, FileUp, FileText, X, Layers, List } from 'lucide-react'
import jsPDF from 'jspdf'
import autoTable from 'jspdf-autotable'
import * as XLSX from 'xlsx'
import { productDisplayName } from '../../utils/productDisplay'
import {
  parseVariantProductName,
  variantProductName,
  productNameExists,
  normalizeProductNameKey,
} from '../../utils/productNames'
import { useTableSelection } from '../../hooks/useTableSelection'
import { TableBulkBar, TableNumberCell, TableSelectCell, TableSelectHeader } from '../table/TableColumns'
import { bulkDeleteLoop } from '../../utils/bulkDelete'

function downloadCsv(filename, csvText) {
  const bom = '\uFEFF'
  const blob = new Blob([bom + csvText], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  URL.revokeObjectURL(a.href)
}

function normalizeSpreadsheetRow(row) {
  const n = {}
  Object.entries(row || {}).forEach(([k, v]) => {
    const key = String(k).trim().toLowerCase().replace(/\s+/g, '_')
    n[key] = v
  })
  return n
}

function generateUPCA() {
  const digits = Array.from({ length: 11 }, () => Math.floor(Math.random() * 10))
  const oddSum = digits[0] + digits[2] + digits[4] + digits[6] + digits[8] + digits[10]
  const evenSum = digits[1] + digits[3] + digits[5] + digits[7] + digits[9]
  const check = (10 - ((oddSum * 3 + evenSum) % 10)) % 10
  return [...digits, check].join('')
}

/** Plain tag or optional count: XL=24 → qty 24; Blue → label only */
function parseTagSegment(seg) {
  const s = String(seg || '').trim()
  if (!s) return null
  const nameOnly = s.replace(/=\s*\d+\s*$/, '').trim()
  if (!nameOnly) return null
  return { name: nameOnly, quantity: null }
}

function dedupeTagsForSave(list) {
  const map = new Map()
  for (const item of list) {
    if (!item || !String(item.name || '').trim()) continue
    const name = String(item.name).trim()
    map.set(name.toLowerCase(), {
      name,
      quantity:
        item.quantity != null &&
        Number.isFinite(Number(item.quantity)) &&
        Number(item.quantity) >= 0
          ? Number(item.quantity)
          : null,
    })
  }
  return [...map.values()]
}

/** Parse import `tags` cell: comma-separated, same rules as the product form (XL=10 = counted; Blue = label). */
function parseTagsColumn(raw) {
  if (raw == null || String(raw).trim() === '') return []
  return dedupeTagsForSave(
    String(raw)
      .split(',')
      .map((seg) => parseTagSegment(seg))
      .filter(Boolean),
  )
}

function sumTaggedQuantities(tags) {
  return tags.reduce((sum, t) => {
    if (t.quantity != null && Number.isFinite(Number(t.quantity))) {
      return sum + Number(t.quantity)
    }
    return sum
  }, 0)
}

function tagsBreakdownStockError(tags, stock) {
  const hasCounted = tags.some(
    (t) => t.quantity != null && Number.isFinite(Number(t.quantity)),
  )
  if (!hasCounted) return null
  const sum = sumTaggedQuantities(tags)
  if (sum !== stock) {
    return `tag counts sum to ${sum} but stock is ${stock} — they must match when you use numbers (e.g. xl=10,lg=20)`
  }
  return null
}

function tagsToApiPayload(tags) {
  return tags.map(({ name, quantity }) => ({
    name,
    quantity: quantity != null ? quantity : null,
  }))
}

const EMPTY = {
  name: '',
  category: '',
  price: '',
  costPrice: '',
  costPriceExpenses: '',
  barcode: '',
  description: '',
  tagChips: [],
  tagDraft: '',
  selectedParentId: '',
}

export function isParentProduct(p) {
  if (!p) return false
  if (p.parentId != null) return false
  const { variantLabel } = parseVariantProductName(p.name)
  if (variantLabel) return false
  return Boolean(p.isParent) || true
}

export function hasVariants(p, allProds = []) {
  if (!p) return false
  if (Array.isArray(p.variants) && p.variants.length > 0) return true
  if (Array.isArray(p.tags) && p.tags.length > 0) return true
  if (allProds.some((other) => other.parentId === p.id)) return true
  const pName = (p.name || '').trim().toLowerCase()
  if (
    pName &&
    allProds.some((other) => {
      if (other.id === p.id) return false
      const { base, variantLabel } = parseVariantProductName(other.name)
      return variantLabel && base.toLowerCase() === pName
    })
  ) {
    return true
  }
  return false
}

export default function Products({ mode = 'parents' }) {
  const { fmt } = useCurrency()
  const { showInfo, showError } = useAlert()
  const { can } = usePermissions()
  const canEdit = can('products.edit') || can('products.create')
  const [currentTab, setCurrentTab] = useState(mode === 'all' ? 'all' : 'parents')
  const [products, setProducts] = useState([])
  const [branches, setBranches] = useState([])
  const [search, setSearch] = useState('')
  const [modal, setModal] = useState(mode === 'create')
  const [form, setForm] = useState(EMPTY)
  const [editId, setEditId] = useState(null)
  const [editingProduct, setEditingProduct] = useState(null)
  const [printOpen, setPrintOpen] = useState(mode === 'labels')
  const [importError, setImportError] = useState('')
  const [tableLoading, setTableLoading] = useState(true)
  const [saving, saveError, runSave, setSaveError] = useAsync()
  const fileRef = useRef(null)

  async function load(silent) {
    if (!silent) setTableLoading(true)
    try {
      const [p, b] = await Promise.all([
        api.get('/products'),
        api.get('/branches').catch(() => []),
      ])
      setProducts(p)
      setBranches(b.filter((br) => br.isActive))
    } catch {} finally {
      if (!silent) setTableLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])
  useTabRefresh('products-all', () => load(true))
  useTabRefresh('products-parents', () => load(true))

  // Sync mode changes from sidebar routing
  useEffect(() => {
    if (mode === 'parents' || mode === 'all') {
      setCurrentTab(mode)
    }
    if (mode === 'create') {
      setForm(EMPTY)
      setEditId(null)
      setEditingProduct(null)
      setSaveError('')
      setModal(true)
    }
    if (mode === 'labels') {
      setPrintOpen(true)
    }
  }, [mode])

  function openAdd() {
    setForm({
      ...EMPTY,
      selectedParentId: '',
    })
    setEditId(null)
    setEditingProduct(null)
    setSaveError('')
    setModal(true)
  }

  function handleSelectParent(parentIdStr) {
    if (!parentIdStr) {
      setForm((f) => ({
        ...f,
        selectedParentId: '',
      }))
      return
    }
    const pid = parseInt(parentIdStr, 10)
    const parent = parentProducts.find((p) => p.id === pid)
    if (!parent) return
    setForm((f) => ({
      ...f,
      selectedParentId: String(pid),
      category: parent.category || f.category,
      price: parent.price != null ? parent.price : f.price,
      costPrice: parent.costPrice != null ? parent.costPrice : f.costPrice,
      costPriceExpenses:
        parent.costPriceExpenses != null ? parent.costPriceExpenses : f.costPriceExpenses,
      description: parent.description || f.description,
    }))
  }

  function openEdit(p) {
    setEditingProduct(p)
    const isParent = isParentProduct(p)
    let chips = []

    if (isParent) {
      if (p.variants && p.variants.length > 0) {
        chips = p.variants.map((v) => {
          const { variantLabel } = parseVariantProductName(v.name)
          return {
            name: variantLabel || v.variant || v.name,
            quantity: v.inventory?.quantity ?? null,
          }
        })
      } else if (p.tags && p.tags.length > 0) {
        chips = dedupeTagsForSave(
          p.tags.map((t) => ({
            name: String(t.name ?? '').trim(),
            quantity:
              t.quantity != null && Number.isFinite(Number(t.quantity))
                ? Number(t.quantity)
                : null,
          })).filter((c) => c.name)
        )
      }
    } else {
      const { variantLabel } = parseVariantProductName(p.name)
      chips = variantLabel ? [{ name: variantLabel, quantity: null }] : []
    }

    setForm({
      name: p.name,
      category: p.category,
      price: p.price,
      costPrice: p.costPrice != null ? p.costPrice : '',
      costPriceExpenses: p.costPriceExpenses != null ? p.costPriceExpenses : '',
      barcode: p.barcode || '',
      description: p.description || '',
      tagChips: chips,
      tagDraft: '',
      selectedParentId: '',
    })
    setEditId(p.id)
    setSaveError('')
    setModal(true)
  }

  function commitTagsFromDraft(chips, draft) {
    const list = [...(chips || [])]
    const tail = parseTagSegment(draft)
    if (tail) list.push(tail)
    return dedupeTagsForSave(list.map((t) => ({ name: t.name, quantity: t.quantity ?? null })))
  }

  function buildTagsPayload() {
    return commitTagsFromDraft(form.tagChips, form.tagDraft).map(({ name, quantity }) => ({
      name,
      quantity: quantity != null ? quantity : null,
    }))
  }

  function handleTagDraftChange(raw) {
    const text = raw != null ? String(raw) : ''
    if (!text.includes(',')) {
      setForm((f) => ({ ...f, tagDraft: text }))
      return
    }
    const parts = text.split(',')
    const draft = parts.pop() ?? ''
    const additions = parts.map(parseTagSegment).filter(Boolean)
    setForm((f) => ({
      ...f,
      tagChips: dedupeTagsForSave([...(f.tagChips || []), ...additions]),
      tagDraft: draft,
    }))
  }

  function removeTagChip(at) {
    setForm((f) => ({
      ...f,
      tagChips: (f.tagChips || []).filter((_, i) => i !== at),
    }))
  }

  async function save() {
    const isAddingToParent = !editId && Boolean(form.selectedParentId)
    const selectedParent = isAddingToParent
      ? parentProducts.find((p) => p.id === parseInt(form.selectedParentId, 10))
      : null

    const tags = buildTagsPayload()

    if (isAddingToParent) {
      if (tags.length === 0 && !form.name.trim()) {
        setSaveError('Please enter a variant name or add at least one variant tag')
        return
      }
    } else {
      if (!form.name.trim()) {
        setSaveError('Product name is required')
        return
      }
    }

    if (!form.category || form.price === '' || form.price === undefined || form.costPrice === '' || form.costPrice === undefined) {
      setSaveError('Category, selling price, and cost price are required')
      return
    }

    const baseName = form.name.trim()
    const baseBody = {
      category: form.category,
      price: form.price,
      costPrice: form.costPrice,
      costPriceExpenses:
        form.costPriceExpenses !== '' && form.costPriceExpenses != null ? form.costPriceExpenses : 0,
      barcode: form.barcode?.trim() ? form.barcode.trim() : null,
      description: form.description || '',
    }

    await runSave(async () => {
      if (editId) {
        const isParent = editingProduct ? isParentProduct(editingProduct) : true
        if (isParent) {
          // Editing parent: updates parent and cascades shared fields & tag variants in backend
          await api.put(`/products/${editId}`, {
            ...baseBody,
            name: baseName,
            tags,
          })
        } else {
          // Editing single variant: updates ONLY this variant product
          await api.put(`/products/${editId}`, {
            ...baseBody,
            name: baseName,
          })
        }
      } else if (isAddingToParent) {
        // Adding variant(s) to existing parent
        const parentIdNum = parseInt(form.selectedParentId, 10)
        await api.post('/products', {
          ...baseBody,
          name: baseName ? (baseName.includes('(') ? baseName : variantProductName(selectedParent?.name || '', baseName)) : undefined,
          variant: baseName ? parseVariantProductName(baseName).variantLabel || baseName : undefined,
          parentId: parentIdNum,
          tags: tags.length ? tags : undefined,
        })
      } else {
        // Creating new product: creates parent and child variants atomically
        await api.post('/products', {
          ...baseBody,
          name: baseName,
          tags,
        })
      }
      setModal(false)
      load(true)
    })
  }

  async function remove(id) {
    if (!confirm('Remove this product?')) return
    await api.delete(`/products/${id}`)
    load(true)
  }

  // ── Export PDF ──
  function exportPDF() {
    const isParents = currentTab === 'parents'
    const doc = new jsPDF({ orientation: 'landscape' })
    doc.setFontSize(14)
    doc.text(isParents ? 'Parent Products List' : 'All Products List', 14, 16)
    autoTable(doc, {
      startY: 22,
      head: [
        isParents
          ? ['#', 'Name', 'Category', 'Variants', 'Cost Price (CP)', 'Overhead Cost', 'Total Cost', 'Selling Price (SP)', 'Profit (P)', 'Barcode', 'Total Stock']
          : ['#', 'Name', 'Type', 'Category', 'Variant', 'Cost Price (CP)', 'Overhead Cost', 'Total Cost', 'Selling Price (SP)', 'Profit (P)', 'Barcode', 'Stock']
      ],
      body: filtered.map((p) => {
        const cp = p.costPrice ?? 0
        const cpe = p.costPriceExpenses ?? 0
        const totalCost = cp + cpe
        const profit = (p.price ?? 0) - totalCost
        const isParent = isParentProduct(p)
        const variantCount = (p.variants || []).length
        const totalStock = variantCount > 0
          ? (p.variants || []).reduce((sum, v) => sum + (v.inventory?.quantity ?? 0), 0)
          : (p.inventory?.quantity ?? 0)

        if (isParents) {
          const vStr = variantCount > 0
            ? `${variantCount} variant${variantCount > 1 ? 's' : ''}`
            : (p.tags || []).length > 0
              ? `${p.tags.length} variant${p.tags.length > 1 ? 's' : ''}`
              : 'Single'
          return [
            p.id, p.name, p.category, vStr,
            fmt(cp), fmt(cpe), fmt(totalCost), fmt(p.price), fmt(profit),
            p.barcode || '—', totalStock,
          ]
        }

        const tagStr = !isParent
          ? (parseVariantProductName(p.name).variantLabel || p.variant || '—')
          : (p.tags || []).map((t) => t.name).join(', ') || '—'

        return [
          p.id, productDisplayName(p), isParent ? 'Single' : 'Variant', p.category, tagStr,
          fmt(cp), fmt(cpe), fmt(totalCost), fmt(p.price), fmt(profit),
          p.barcode || '—', p.inventory?.quantity ?? 0,
        ]
      }),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [0, 102, 204] },
    })
    doc.save(isParents ? 'parent-products.pdf' : 'all-products.pdf')
  }

  // ── Export Excel ──
  function exportExcel() {
    const isParents = currentTab === 'parents'
    const rows = filtered.map((p) => {
      const cp = p.costPrice ?? 0
      const cpe = p.costPriceExpenses ?? 0
      const totalCost = cp + cpe
      const profit = (p.price ?? 0) - totalCost
      const isParent = isParentProduct(p)
      const variantCount = (p.variants || []).length
      const totalStock = variantCount > 0
        ? (p.variants || []).reduce((sum, v) => sum + (v.inventory?.quantity ?? 0), 0)
        : (p.inventory?.quantity ?? 0)

      if (isParents) {
        return {
          ID: p.id,
          Name: p.name,
          Category: p.category,
          VariantsCount: variantCount,
          CostPrice: cp,
          OverheadCost: cpe,
          CostPriceExpenses: cpe,
          TotalCost: totalCost,
          SellingPrice: p.price,
          Profit: profit,
          Barcode: p.barcode || '',
          TotalStock: totalStock,
          LowStockAlert: p.inventory?.lowStockAlert ?? 10,
          Supplier: p.inventory?.supplier || '',
          Description: p.description || '',
        }
      }

      return {
        ID: p.id,
        Name: productDisplayName(p),
        Type: isParent ? 'Single' : 'Variant',
        Category: p.category,
        VariantLabel: !isParent ? (parseVariantProductName(p.name).variantLabel || p.variant || '') : '',
        Tags: (p.tags || []).map((t) => t.name).join(', '),
        CostPrice: cp,
        OverheadCost: cpe,
        CostPriceExpenses: cpe,
        TotalCost: totalCost,
        SellingPrice: p.price,
        Profit: profit,
        Barcode: p.barcode || '',
        Stock: p.inventory?.quantity ?? 0,
        LowStockAlert: p.inventory?.lowStockAlert ?? 10,
        Supplier: p.inventory?.supplier || '',
        Description: p.description || '',
      }
    })
    const ws = XLSX.utils.json_to_sheet(rows)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, isParents ? 'Parent Products' : 'All Products')
    XLSX.writeFile(wb, isParents ? 'parent-products.xlsx' : 'all-products.xlsx')
  }

  function downloadImportTemplate() {
    downloadCsv(
      'product-import-template.csv',
      [
        'name,category,cost_price,overhead_cost,selling_price,barcode,stock,low_stock_alert,supplier,description,tags',
        'T-Shirt Apparel,Apparel,100,20,150,,30,10,China,Optional notes,xl=10,lg=10,sm=10',
      ].join('\n') + '\n'
    )
  }

  // ── Import CSV/Excel ──
  function handleImport(e) {
    const file = e.target.files[0]
    if (!file) return
    setImportError('')
    const reader = new FileReader()
    reader.onload = async (evt) => {
      try {
        const wb = XLSX.read(evt.target.result, { type: 'binary' })
        const ws = wb.Sheets[wb.SheetNames[0]]
        const rows = XLSX.utils.sheet_to_json(ws)
        let imported = 0, skipped = 0
        const skipNotes = []
        const existingKeys = new Set(products.map((p) => normalizeProductNameKey(p.name)))
        for (const row of rows) {
          const r = normalizeSpreadsheetRow(row)
          const name = r.name
          const category = r.category
          const price = parseFloat(
            r.selling_price ?? r.sellingprice ?? r.price ?? r.sell_price ?? ''
          )
          const costPrice = parseFloat(r.cost_price ?? r.costprice ?? r.cost ?? '')
          const costPriceExpenses = parseFloat(
            r.overhead_cost ?? r.overhead ?? r.overheadcost ?? r.cost_price_expenses ?? r.costpriceexpenses ?? r.cpe ?? r.cost_expenses ?? r.expenses ?? '0'
          )
          const validCpe = Number.isNaN(costPriceExpenses) ? 0 : Math.max(0, costPriceExpenses)
          if (!name || !category || Number.isNaN(price) || Number.isNaN(costPrice)) {
            skipped++
            continue
          }
          const bcRaw = r.barcode ?? r.upc ?? r.ean
          const barcode =
            bcRaw != null && String(bcRaw).trim() !== '' ? String(bcRaw).trim() : undefined
          const stockNum = parseInt(r.stock ?? r.quantity ?? r.qty ?? 0, 10) || 0
          const tagsCell = r.tags ?? r.tag_breakdown ?? r.variants ?? ''
          const tagsParsed = parseTagsColumn(tagsCell)
          const bdErr = tagsBreakdownStockError(tagsParsed, stockNum)
          if (bdErr) {
            skipped++
            if (skipNotes.length < 12) skipNotes.push(`${name}: ${bdErr}`)
            continue
          }
          const tagsPayload = tagsToApiPayload(tagsParsed)
          try {
            const basePayload = {
              name,
              category,
              price,
              costPrice,
              costPriceExpenses: validCpe,
              barcode,
              description: r.description ?? r.desc ?? '',
              quantity: stockNum,
              lowStockAlert: parseInt(r.low_stock_alert ?? r.lowstockalert ?? 10, 10) || 10,
              supplier: r.supplier ?? r.vendor ?? '',
            }
            const nameKey = normalizeProductNameKey(name)
            if (existingKeys.has(nameKey)) {
              skipNotes.push(`"${name}" already exists`)
              skipped++
              continue
            }
            if (tagsPayload.length) {
              await api.post('/products', {
                ...basePayload,
                tags: tagsPayload,
              })
              existingKeys.add(nameKey)
              for (const t of tagsPayload) {
                existingKeys.add(normalizeProductNameKey(variantProductName(name, t.name)))
              }
              imported += 1 + tagsPayload.length
            } else {
              await api.post('/products', { ...basePayload, tags: [] })
              existingKeys.add(nameKey)
              imported++
            }
          } catch { skipped++ }
        }
        await load(true)
        showInfo(
          `Import complete: ${imported} added, ${skipped} skipped.` +
            (skipNotes.length ? ` — ${skipNotes.join(' | ')}` : '')
        )
      } catch (err) {
        setImportError('Failed to parse file. Make sure it is a valid CSV or Excel file.')
      }
    }
    reader.readAsBinaryString(file)
    e.target.value = ''
  }

  const parentProducts = products.filter(isParentProduct)
  const allProducts = products.filter((p) => {
    const isParent = isParentProduct(p)
    if (!isParent) return true
    return !hasVariants(p, products)
  })
  const activeList = currentTab === 'parents' ? parentProducts : allProducts

  const filtered = activeList.filter((p) => {
    const q = search.trim().toLowerCase()
    if (!q) return true
    return (
      productDisplayName(p).toLowerCase().includes(q) ||
      (p.barcode && p.barcode.includes(search)) ||
      p.category.toLowerCase().includes(q) ||
      (p.tags || []).some((t) => t.name && String(t.name).toLowerCase().includes(q)) ||
      (p.variants || []).some((v) => v.name && String(v.name).toLowerCase().includes(q))
    )
  })

  const { selectedIds, bulkDeleting, setBulkDeleting, toggle, toggleAll, allSelected, clear } =
    useTableSelection(filtered)

  async function removeSelected() {
    if (!selectedIds.length) return
    if (!confirm(`Remove ${selectedIds.length} product(s)?`)) return
    setBulkDeleting(true)
    try {
      await bulkDeleteLoop(api, '/products', selectedIds)
      clear()
      load(true)
    } catch (err) {
      showError(err.message || 'Bulk delete failed')
    } finally {
      setBulkDeleting(false)
    }
  }

  const isParentsTab = currentTab === 'parents'
  const tableCols = (canEdit ? 13 : 11) + (isParentsTab ? 0 : 1)

  return (
    <div>
      {/* Sub-tabs / View switcher */}
      <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
        <button
          type="button"
          className={`btn ${isParentsTab ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => {
            setCurrentTab('parents')
            clear()
          }}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, padding: '7px 16px', borderRadius: 8 }}
        >
          <Layers size={15} /> Parent Products ({parentProducts.length})
        </button>
        <button
          type="button"
          className={`btn ${!isParentsTab ? 'btn-primary' : 'btn-outline'}`}
          onClick={() => {
            setCurrentTab('all')
            clear()
          }}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600, padding: '7px 16px', borderRadius: 8 }}
        >
          <List size={15} /> All Products ({allProducts.length})
        </button>
      </div>

      <div className="section-header">
        <div className="section-title"><h2>{isParentsTab ? 'Parent Products' : 'All Products'}</h2><RefreshButton onRefresh={() => load(true)} /></div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {/* Export buttons */}
          <button className="btn btn-outline" onClick={exportPDF} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <FileText size={14} strokeWidth={2} /> PDF
          </button>
          <button className="btn btn-outline" onClick={exportExcel} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <FileDown size={14} strokeWidth={2} /> Excel
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                className="btn btn-outline"
                onClick={downloadImportTemplate}
                style={{ display: 'flex', alignItems: 'center', gap: 5 }}
              >
                <FileDown size={14} strokeWidth={2} /> CSV template
              </button>
              <button className="btn btn-outline" onClick={() => fileRef.current?.click()} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <FileUp size={14} strokeWidth={2} /> Import
              </button>
              <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" style={{ display: 'none' }} onChange={handleImport} />
              <button className="btn btn-primary" onClick={openAdd} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <Plus size={15} strokeWidth={2.5} /> {isParentsTab ? 'Add Parent Product' : 'Add Variant'}
              </button>
            </>
          )}
        </div>
      </div>

      {importError && <div className="error-message" style={{ marginBottom: 12 }}>{importError}</div>}
      {canEdit && (
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12, lineHeight: 1.5 }}>
          <strong>Import</strong>: optional spreadsheet column{' '}
          <code style={{ fontSize: 12 }}>tags</code> (aliases:{' '}
          <code style={{ fontSize: 12 }}>tag_breakdown</code>,{' '}
          <code style={{ fontSize: 12 }}>variants</code>). When tags are present, both the parent product and child variant products are automatically created.
        </p>
      )}

      <div className="search-bar">
        <div style={{ position: 'relative', flex: 1 }}>
          <Search size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-light)', pointerEvents: 'none' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isParentsTab ? 'Search parent products by name, category, barcode…' : 'Search all products by name, tags, barcode or category…'}
            style={{ paddingLeft: 36 }}
          />
        </div>
      </div>

      {canEdit && (
        <TableBulkBar
          selectedCount={selectedIds.length}
          onDelete={removeSelected}
          onClear={clear}
          deleting={bulkDeleting}
          entityLabel="product"
        />
      )}

      <div className="table-container">
        <table className="data-table">
          <thead>
            <tr>
              {canEdit && (
                <TableSelectHeader
                  checked={allSelected}
                  disabled={tableLoading || !filtered.length}
                  onChange={toggleAll}
                />
              )}
              <th style={{ width: 44, textAlign: 'center' }}>#</th>
              <th style={{ minWidth: 180 }}>Name</th>
              {!isParentsTab && <th style={{ width: 80, whiteSpace: 'nowrap' }}>Type</th>}
              <th style={{ whiteSpace: 'nowrap' }}>Category</th>
              <th style={{ whiteSpace: 'nowrap' }}>{isParentsTab ? 'Variants' : 'Variant'}</th>
              <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Cost Price (CP)</th>
              <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Overhead Cost</th>
              <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Total Cost</th>
              <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Selling Price (SP)</th>
              <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>Profit (P)</th>
              <th style={{ whiteSpace: 'nowrap' }}>Barcode</th>
              <th style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>{isParentsTab ? 'Total Stock' : 'Stock'}</th>
              {canEdit && <th style={{ whiteSpace: 'nowrap' }}>Actions</th>}
            </tr>
          </thead>
          <tbody>
            {tableLoading && <LoadingRow cols={tableCols} />}
            {!tableLoading && filtered.length === 0 && (
              <tr><td colSpan={tableCols} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '32px 0' }}>No products found</td></tr>
            )}
            {!tableLoading && filtered.map((p, idx) => {
              const cp = p.costPrice ?? 0
              const cpe = p.costPriceExpenses ?? 0
              const totalCost = cp + cpe
              const profit = (p.price ?? 0) - totalCost
              const isParent = isParentProduct(p)
              const variantCount = (p.variants || []).length
              const totalStock = isParentsTab && variantCount > 0
                ? (p.variants || []).reduce((sum, v) => sum + (v.inventory?.quantity ?? 0), 0)
                : (p.inventory?.quantity ?? 0)
              const variantNames = (p.variants || []).map((v) => parseVariantProductName(v.name).variantLabel || v.variant || v.name).join(', ')
              const displayName = isParentsTab ? p.name : productDisplayName(p)

              return (
                <tr key={p.id}>
                  {canEdit && (
                    <TableSelectCell checked={selectedIds.includes(p.id)} onChange={(c) => toggle(p.id, c)} />
                  )}
                  <TableNumberCell index={idx} />
                  <td style={{ minWidth: 180, maxWidth: 280 }}>
                    <div
                      title={displayName}
                      style={{
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {displayName}
                    </div>
                  </td>
                  {!isParentsTab && (
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {isParent ? (
                        <span className="badge badge-primary" style={{ fontSize: 11, padding: '2px 7px', whiteSpace: 'nowrap' }}>Single</span>
                      ) : (
                        <span className="badge badge-secondary" style={{ fontSize: 11, padding: '2px 7px', whiteSpace: 'nowrap' }}>Variant</span>
                      )}
                    </td>
                  )}
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <span className="badge badge-info">{p.category}</span>
                  </td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap', maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {isParentsTab ? (
                      variantCount > 0 ? (
                        <span className="badge badge-info" title={variantNames} style={{ cursor: 'help' }}>
                          {variantCount} variant{variantCount > 1 ? 's' : ''}
                        </span>
                      ) : (p.tags || []).length > 0 ? (
                        <span className="badge badge-info">
                          {p.tags.length} variant{p.tags.length > 1 ? 's' : ''}
                        </span>
                      ) : (
                        <span className="badge badge-neutral" style={{ opacity: 0.7 }}>Single</span>
                      )
                    ) : (
                      !isParent ? (
                        <span className="badge badge-neutral" style={{ fontWeight: 600 }}>
                          {parseVariantProductName(p.name).variantLabel || p.variant || '—'}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>—</span>
                      )
                    )}
                  </td>
                  <td style={{ textAlign: 'right', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{fmt(cp)}</td>
                  <td style={{ textAlign: 'right', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{fmt(cpe)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 600, whiteSpace: 'nowrap' }}>{fmt(totalCost)}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>{fmt(p.price)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <span
                      style={{
                        fontWeight: 700,
                        color: profit >= 0 ? 'var(--success)' : 'var(--danger)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {fmt(profit)}
                    </span>
                  </td>
                  <td style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{p.barcode || '—'}</td>
                  <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                    <span className={`badge ${totalStock <= (p.inventory?.lowStockAlert ?? 10) ? 'badge-warning' : 'badge-success'}`}>
                      {totalStock} {isParentsTab && variantCount > 0 ? 'total' : ''}
                    </span>
                  </td>
                  {canEdit && (
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <div className="action-group">
                        <button className="icon-btn primary" title="Edit" onClick={() => openEdit(p)}><Pencil size={13} strokeWidth={2} /></button>
                        <button className="icon-btn danger" title="Delete" onClick={() => remove(p.id)}><Trash2 size={13} strokeWidth={2} /></button>
                      </div>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {modal && (
        <Modal
          title={
            editId
              ? (editingProduct && !isParentProduct(editingProduct)
                  ? `Edit Variant: ${editingProduct?.name || form.name}`
                  : `Edit Parent Product: ${editingProduct?.name || form.name}`)
              : isParentsTab
                ? 'Create Parent Product'
                : form.selectedParentId
                  ? `Add Variant: ${parentProducts.find((p) => p.id === parseInt(form.selectedParentId, 10))?.name || 'Parent'}`
                  : 'Add Product / Variant'
          }
          onClose={() => setModal(false)}
          footer={
            <>
              <button className="btn btn-outline" onClick={() => setModal(false)} disabled={saving}>
                Cancel
              </button>
              <SaveBtn loading={saving} onClick={save}>
                {editId
                  ? 'Save Changes'
                  : isParentsTab
                    ? 'Create Parent Product'
                    : form.selectedParentId
                      ? 'Add Variant'
                      : 'Save Product'}
              </SaveBtn>
            </>
          }
        >
          {editId && editingProduct && isParentProduct(editingProduct) && (
            <div style={{
              background: 'rgba(0, 102, 204, 0.08)',
              border: '1px solid rgba(0, 102, 204, 0.25)',
              borderRadius: 8,
              padding: '10px 14px',
              marginBottom: 16,
              fontSize: 13,
              color: 'var(--text)',
              lineHeight: 1.4,
            }}>
              <strong>Parent Product:</strong> Saving changes to category, cost price, overhead cost, selling price, or description will <strong>automatically cascade to all child variant products</strong>.
            </div>
          )}

          {editId && editingProduct && !isParentProduct(editingProduct) && (
            <div style={{
              background: 'rgba(128, 90, 213, 0.08)',
              border: '1px solid rgba(128, 90, 213, 0.3)',
              borderRadius: 8,
              padding: '10px 14px',
              marginBottom: 16,
              fontSize: 13,
              color: 'var(--text)',
              lineHeight: 1.4,
            }}>
              <strong>Variant Product:</strong> Editing this variant affects <strong>only this product</strong>. Sibling variants and the parent product will remain unchanged.
            </div>
          )}

          {!editId && !isParentsTab && (
            <div className="form-group" style={{ marginBottom: 14 }}>
              <label style={{ fontWeight: 600 }}>Parent Product (Optional)</label>
              <select
                value={form.selectedParentId}
                onChange={(e) => handleSelectParent(e.target.value)}
                style={{ width: '100%', padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)' }}
              >
                <option value="">— None (Create new parent / standalone product) —</option>
                {parentProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.category})
                  </option>
                ))}
              </select>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, display: 'block' }}>
                Select an existing parent product to add more variants to it, or choose None to create a standalone product.
              </span>
            </div>
          )}

          {!editId && form.selectedParentId && (
            <div style={{
              background: 'rgba(0, 102, 204, 0.08)',
              border: '1px solid rgba(0, 102, 204, 0.25)',
              borderRadius: 8,
              padding: '10px 14px',
              marginBottom: 16,
              fontSize: 13,
              color: 'var(--text)',
              lineHeight: 1.4,
            }}>
              <strong>Adding variant(s) to Parent: {parentProducts.find((p) => p.id === parseInt(form.selectedParentId, 10))?.name}</strong>. Category, pricing, and overhead cost have been pre-filled from this parent. Add one or more variants below.
            </div>
          )}

          <div className="form-row">
            <div className="form-group">
              <label>
                {form.selectedParentId
                  ? 'Variant Name (or use tags below)'
                  : isParentsTab
                    ? 'Parent Product Name *'
                    : 'Name *'}
              </label>
              <input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder={
                  form.selectedParentId
                    ? 'e.g. Navy Blue (or leave blank and use tags below)'
                    : isParentsTab
                      ? 'e.g. Classic T-Shirt'
                      : 'Product name'
                }
                autoFocus
              />
            </div>
            <div className="form-group"><label>Category *</label><input value={form.category} onChange={e => setForm(f => ({ ...f, category: e.target.value }))} placeholder="e.g. Apparel" /></div>
          </div>
          <div className="form-row" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 12 }}>
            <div className="form-group">
              <label>Cost Price (CP) *</label>
              <input type="number" step="0.01" min="0" value={form.costPrice} onChange={e => setForm(f => ({ ...f, costPrice: e.target.value }))} placeholder="0.00" />
            </div>
            <div className="form-group">
              <label>Overhead Cost</label>
              <input type="number" step="0.01" min="0" value={form.costPriceExpenses} onChange={e => setForm(f => ({ ...f, costPriceExpenses: e.target.value }))} placeholder="0.00" />
              <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4, display: 'block' }}>
                Transportation, delivery, logistics, shipping, etc.
              </span>
            </div>
            <div className="form-group">
              <label>Selling Price (SP) *</label>
              <input type="number" step="0.01" min="0" value={form.price} onChange={e => setForm(f => ({ ...f, price: e.target.value }))} placeholder="0.00" />
            </div>
          </div>

          {/* Cost & Profit Live Breakdown */}
          {(() => {
            const cp = parseFloat(form.costPrice) || 0
            const cpe = parseFloat(form.costPriceExpenses) || 0
            const sp = parseFloat(form.price) || 0
            const totalCost = cp + cpe
            const profit = sp - totalCost
            return (
              <div style={{
                background: 'var(--surface2)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: '10px 14px',
                marginBottom: 16,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
                fontSize: 12.5,
              }}>
                <div><span style={{ color: 'var(--text-muted)' }}>Cost Price (CP): </span><strong>{fmt(cp)}</strong></div>
                <div><span style={{ color: 'var(--text-muted)' }}>+ Overhead Cost: </span><strong>{fmt(cpe)}</strong></div>
                <div><span style={{ color: 'var(--text-muted)' }}>= Total Cost: </span><strong>{fmt(totalCost)}</strong></div>
                <div><span style={{ color: 'var(--text-muted)' }}>Selling Price (SP): </span><strong>{fmt(sp)}</strong></div>
                <div>
                  <span style={{ color: 'var(--text-muted)' }}>Profit (P): </span>
                  <strong style={{ color: profit >= 0 ? 'var(--success)' : 'var(--danger)', fontSize: 13.5 }}>
                    {fmt(profit)}
                  </strong>
                </div>
              </div>
            )
          })()}
          <div className="form-row">
            <div className="form-group">
              <label>Barcode (UPC-A)</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input value={form.barcode} onChange={e => setForm(f => ({ ...f, barcode: e.target.value }))} placeholder="12-digit UPC-A" maxLength={12} style={{ flex: 1 }} />
                <button type="button" className="btn btn-outline" onClick={() => setForm(f => ({ ...f, barcode: generateUPCA() }))} style={{ display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
                  <Barcode size={14} strokeWidth={2} /> Generate
                </button>
              </div>
              <BarcodeDisplay value={form.barcode} />
            </div>
          </div>
          <div className="form-row">
            <div className="form-group"><label>Description</label><input value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="Optional description" /></div>
          </div>
          {(!editId || (editingProduct && isParentProduct(editingProduct))) && (
            <div className="form-group">
              <label>{form.selectedParentId ? 'Variants to Add' : 'Variants / Tags'}</label>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: '0 0 8px', lineHeight: 1.4 }}>
                {editId
                  ? 'Each chip represents a child variant product. Adding a new tag creates the variant; removing a tag removes that variant.'
                  : form.selectedParentId
                    ? `Type variant(s) (e.g. XL, XXL, 3XL), then comma—each chip will be created as a new variant under ${parentProducts.find((p) => p.id === parseInt(form.selectedParentId, 10))?.name || 'this parent'}.`
                    : isParentsTab
                      ? 'Type a variant (e.g. Red, Blue, XL), then comma—it becomes a chip. Each chip creates a child variant product linked to this parent.'
                      : 'Type a variant, then comma—it becomes a chip. Each chip creates a variant product linked to this parent (e.g. Jeans (Black)).'}
              </p>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 8,
                  minHeight: 44,
                  padding: '8px 10px',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  background: 'var(--bg-card, #fff)',
                }}
              >
                {(form.tagChips || []).map((c, idx) => (
                  <span
                    key={`${c.name}-${idx}`}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '4px 8px',
                      borderRadius: 999,
                      background: 'var(--primary-light, rgba(0,100,160,0.12))',
                      border: '1px solid var(--border)',
                      fontSize: 13,
                      maxWidth: '100%',
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 140 }}>
                      {c.name}
                    </span>
                    <button
                      type="button"
                      className="icon-btn danger"
                      style={{ padding: 2 }}
                      aria-label={`Remove tag ${c.name}`}
                      onClick={() => removeTagChip(idx)}
                    >
                      <X size={12} strokeWidth={2.5} />
                    </button>
                  </span>
                ))}
                <input
                  type="text"
                  value={form.tagDraft ?? ''}
                  onChange={(e) => handleTagDraftChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Backspace') return
                    if ((form.tagDraft || '').length) return
                    e.preventDefault()
                    setForm((f) => ({
                      ...f,
                      tagChips: (f.tagChips || []).slice(0, -1),
                    }))
                  }}
                  placeholder={
                    form.tagChips?.length ? 'Another variant…' : 'Black, Blue, White…'
                  }
                  style={{
                    flex: '1 0 140px',
                    minWidth: 120,
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    fontSize: 14,
                  }}
                />
              </div>
            </div>
          )}
          {saveError && <div className="error-message">{saveError}</div>}
        </Modal>
      )}

      {printOpen && <BarcodePrintSheet products={products} onClose={() => setPrintOpen(false)} />}
    </div>
  )
}
