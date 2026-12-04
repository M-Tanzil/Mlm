import { useState } from 'react';
import { api } from '../../api/client.js';
import DataTable, { StatusPill } from '../../components/DataTable.jsx';
import Modal from '../../components/Modal.jsx';
import FormField, { inputCls } from '../../components/FormField.jsx';
import { apiMessage, useList, useOptions } from '../inventory/useList.js';

const money = (v) => `₹${Number(v).toLocaleString('en-IN')}`;
const emptyForm = () => ({ name: '', price: '', bv: '', items: [{ product_id: '', qty: 1, label: '' }] });

export default function PackagesPage() {
  const limit = 20;
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const list = useList('/packages', { page, limit, q, active: status || undefined });
  const products = useOptions('/inventory/products');

  const [editing, setEditing] = useState(null); // null = closed, 'new', or the package id
  const [form, setForm] = useState(emptyForm());
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pageError, setPageError] = useState('');

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setItem = (i, patch) =>
    setForm((f) => ({ ...f, items: f.items.map((it, n) => (n === i ? { ...it, ...patch } : it)) }));

  function openNew() {
    setForm(emptyForm());
    setFormError('');
    setEditing('new');
  }

  async function openEdit(row) {
    setPageError('');
    try {
      const { data: p } = await api.get(`/packages/${row.id}`);
      setForm({
        name: p.name,
        price: String(p.price),
        bv: String(p.bv),
        items: p.items.map((i) => ({ product_id: i.product_id, qty: i.qty, label: `${i.sku} · ${i.product_name}` })),
      });
      setFormError('');
      setEditing(row.id);
    } catch (e) {
      setPageError(apiMessage(e, 'Could not open the package'));
    }
  }

  async function submit(e) {
    e.preventDefault();
    const items = form.items.filter((i) => i.product_id).map((i) => ({ product_id: Number(i.product_id), qty: Number(i.qty) }));
    if (!form.name.trim()) return setFormError('Enter the package name');
    if (form.price === '' || form.bv === '') return setFormError('Enter the price and the BV');
    if (items.length === 0) return setFormError('Add at least one product');
    if (items.some((i) => !Number.isInteger(i.qty) || i.qty < 1)) return setFormError('Each quantity must be 1 or more');

    setSaving(true);
    setFormError('');
    const body = { name: form.name.trim(), price: Number(form.price), bv: Number(form.bv), items };
    try {
      if (editing === 'new') await api.post('/packages', body);
      else await api.put(`/packages/${editing}`, body);
      setEditing(null);
      if (editing === 'new') setPage(1);
      list.reload();
    } catch (err) {
      setFormError(apiMessage(err, 'Could not save the package'));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(row) {
    setPageError('');
    try {
      await api.put(`/packages/${row.id}`, { active: !row.active });
      list.reload();
    } catch (err) {
      setPageError(apiMessage(err, 'Could not update the package'));
    }
  }

  const columns = [
    { key: 'name', label: 'Package' },
    { key: 'price', label: 'Price', render: (r) => money(r.price) },
    { key: 'bv', label: 'BV' },
    { key: 'item_count', label: 'Products' },
    { key: 'active', label: 'Status', render: (r) => <StatusPill active={r.active} /> },
    {
      key: 'actions',
      label: '',
      render: (r) => (
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={() => openEdit(r)} className="h-9 px-3 rounded-lg border border-gray-300 text-sm hover:bg-gray-50">Edit</button>
          <button type="button" onClick={() => toggle(r)} className="h-9 px-3 rounded-lg border border-gray-300 text-sm hover:bg-gray-50">
            {r.active ? 'Deactivate' : 'Activate'}
          </button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Packages</h1>
        <button type="button" onClick={openNew} className="h-11 rounded-lg bg-indigo-600 px-5 text-sm font-semibold text-white hover:bg-indigo-700">
          New package
        </button>
      </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <input
          className={inputCls}
          placeholder="Search package"
          aria-label="Search package"
          value={q}
          onChange={(e) => { setQ(e.target.value); setPage(1); }}
        />
        <select className={inputCls} aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All</option>
          <option value="true">Active</option>
          <option value="false">Inactive</option>
        </select>
      </div>

      {(pageError || list.error) && <p className="text-sm text-red-600">{pageError || list.error}</p>}

      <DataTable columns={columns} rows={list.rows} loading={list.loading} total={list.total} page={page} limit={limit} onPage={setPage} emptyText="No packages yet" />

      <Modal open={editing !== null} title={editing === 'new' ? 'New package' : 'Edit package'} onClose={() => setEditing(null)}>
        <form onSubmit={submit} className="space-y-4">
          <FormField label="Package name" id="pk-name" required>
            <input id="pk-name" className={inputCls} value={form.name} onChange={set('name')} />
          </FormField>
          <div className="grid grid-cols-2 gap-3">
            <FormField label="Price (₹)" id="pk-price" required>
              <input id="pk-price" type="number" min="0" step="0.01" className={inputCls} value={form.price} onChange={set('price')} />
            </FormField>
            <FormField label="Business volume (BV)" id="pk-bv" required>
              <input id="pk-bv" type="number" min="0" step="0.01" className={inputCls} value={form.bv} onChange={set('bv')} />
            </FormField>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-gray-700">Products in this package <span className="text-red-600">*</span></legend>
            {form.items.map((it, i) => (
              <div key={i} className="flex items-center gap-2">
                <select
                  className={inputCls}
                  aria-label={`Product ${i + 1}`}
                  value={it.product_id}
                  onChange={(e) => setItem(i, { product_id: e.target.value })}
                >
                  <option value="">Choose a product</option>
                  {/* a product that was deactivated after it was added still has to show */}
                  {it.product_id && !products.some((p) => p.id === Number(it.product_id)) && (
                    <option value={it.product_id}>{it.label || `Product #${it.product_id}`}</option>
                  )}
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.sku} · {p.name}</option>
                  ))}
                </select>
                <input
                  type="number"
                  min="1"
                  step="1"
                  aria-label={`Quantity ${i + 1}`}
                  className={`${inputCls} w-20 shrink-0`}
                  value={it.qty}
                  onChange={(e) => setItem(i, { qty: e.target.value })}
                />
                <button
                  type="button"
                  aria-label={`Remove product ${i + 1}`}
                  disabled={form.items.length === 1}
                  onClick={() => setForm((f) => ({ ...f, items: f.items.filter((_, n) => n !== i) }))}
                  className="h-11 w-11 shrink-0 rounded-lg border border-gray-300 text-lg text-gray-500 hover:bg-gray-50 disabled:opacity-40"
                >
                  ×
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, items: [...f.items, { product_id: '', qty: 1, label: '' }] }))}
              className="h-10 rounded-lg border border-dashed border-gray-300 px-4 text-sm text-gray-700 hover:bg-gray-50"
            >
              + Add product
            </button>
          </fieldset>

          {formError && <p className="text-sm text-red-600">{formError}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setEditing(null)} className="h-11 rounded-lg border border-gray-300 px-5 text-sm">Cancel</button>
            <button disabled={saving} className="h-11 rounded-lg bg-indigo-600 px-5 text-sm font-semibold text-white disabled:opacity-60">
              {saving ? 'Saving…' : 'Save package'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}