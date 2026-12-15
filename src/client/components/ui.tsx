/**
 * Lightweight, accessible, DSH-native UI controls (.tv3-*).
 * Pure React + verified --dsw-alias-* theme tokens only.
 */

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type DragEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { IconAlert, IconCheck, IconChevron, IconUpload, IconX } from './Icons'

// ── Button ───────────────────────────────────────────────────────────────────

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger'
  size?: 'sm' | 'md'
  iconOnly?: boolean
  loading?: boolean
}

export function Button({
  variant = 'secondary',
  size = 'md',
  iconOnly = false,
  loading = false,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const cls = [
    'tv3-btn',
    `tv3-btn-${variant}`,
    size === 'sm' ? 'tv3-btn-sm' : '',
    iconOnly ? 'tv3-btn-icon' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button type={type} className={cls} disabled={disabled || loading} aria-busy={loading || undefined} {...rest}>
      {loading ? (iconOnly ? '…' : '处理中…') : children}
    </button>
  )
}

// ── PillTabs ─────────────────────────────────────────────────────────────────

export interface PillTabItem<T extends string = string> {
  id: T
  label: string
  icon?: ReactNode
  count?: number
}

export function PillTabs<T extends string>({
  items,
  value,
  onChange,
  size = 'md',
}: {
  items: PillTabItem<T>[]
  value: T
  onChange: (id: T) => void
  size?: 'sm' | 'md'
}) {
  return (
    <div className={`tv3-pills ${size === 'sm' ? 'tv3-pills-sm' : ''}`} role="tablist">
      {items.map((item) => {
        const active = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            className={`tv3-pill ${active ? 'tv3-pill-active' : ''}`}
            onClick={() => onChange(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
            {typeof item.count === 'number' && <span className="tv3-pill-count">{item.count}</span>}
          </button>
        )
      })}
    </div>
  )
}

// ── Badge ────────────────────────────────────────────────────────────────────

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'brand' | 'success' | 'warn' | 'danger'
  children: ReactNode
}) {
  return <span className={`tv3-badge tv3-badge-${tone}`}>{children}</span>
}

// ── Toggle ───────────────────────────────────────────────────────────────────

export function Toggle({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="tv3-switch"
      onClick={(e) => {
        e.stopPropagation()
        if (!disabled) onChange(!checked)
      }}
    >
      <span className="tv3-switch-thumb" />
    </button>
  )
}

// ── Field ────────────────────────────────────────────────────────────────────

export function Field({
  label,
  hint,
  extra,
  children,
}: {
  label: string
  hint?: string
  extra?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="tv3-field">
      <div className="tv3-field-label">
        <span>{label}</span>
        {extra}
      </div>
      {children}
      {hint && <div className="tv3-field-hint">{hint}</div>}
    </div>
  )
}

// ── CollapsibleCard ──────────────────────────────────────────────────────────

export function CollapsibleCard({
  title,
  badge,
  defaultOpen = false,
  children,
}: {
  title: string
  badge?: ReactNode
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="tv3-collapsible">
      <button
        type="button"
        className="tv3-collapsible-btn"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="tv3-row">
          <IconChevron size={15} dir={open ? 'down' : 'right'} />
          <span>{title}</span>
          {badge}
        </span>
      </button>
      {open && <div className="tv3-collapsible-body">{children}</div>}
    </div>
  )
}

// ── Modal (Portaled to document.body to stay outside header/composer clip) ──

export function Modal({
  open,
  title,
  subtitle,
  badge,
  size = 'md',
  onClose,
  footer,
  children,
}: {
  open: boolean
  title: string
  subtitle?: string
  badge?: ReactNode
  size?: 'md' | 'lg' | 'xl'
  onClose: () => void
  footer?: ReactNode
  children: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  const sizeCls = size === 'xl' ? 'tv3-modal-xl' : size === 'lg' ? 'tv3-modal-lg' : ''

  const dialog = (
    <div
      className="tv3-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={`tv3-modal ${sizeCls}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="tv3-modal-head">
          <div className="tv3-modal-head-text">
            <h3 className="tv3-modal-title">
              <span>{title}</span>
              {badge}
            </h3>
            {subtitle && <p className="tv3-modal-subtitle">{subtitle}</p>}
          </div>
          <Button variant="ghost" size="sm" iconOnly aria-label="关闭" onClick={onClose}>
            <IconX size={16} />
          </Button>
        </div>
        <div className="tv3-modal-body">{children}</div>
        {footer && <div className="tv3-modal-foot">{footer}</div>}
      </div>
    </div>
  )

  return typeof document !== 'undefined' && document.body ? createPortal(dialog, document.body) : dialog
}

// ── EmptyState ───────────────────────────────────────────────────────────────

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="tv3-empty">
      {icon && <div className="tv3-empty-icon">{icon}</div>}
      <div className="tv3-empty-title">{title}</div>
      {description && <div className="tv3-empty-desc">{description}</div>}
      {action}
    </div>
  )
}

// ── DirtyBar ─────────────────────────────────────────────────────────────────

export function DirtyBar({
  dirty,
  saving,
  label = '有未保存的更改',
  onSave,
  onReset,
}: {
  dirty: boolean
  saving?: boolean
  label?: string
  onSave: () => void
  onReset: () => void
}) {
  useEffect(() => {
    if (!dirty || saving) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        onSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dirty, saving, onSave])

  if (!dirty) return null
  return (
    <div className="tv3-dirty-bar">
      <span className="tv3-dirty-label">{label}</span>
      <div className="tv3-row">
        <Button variant="ghost" size="sm" onClick={onReset} disabled={saving}>
          撤销
        </Button>
        <Button variant="primary" size="sm" onClick={onSave} loading={saving} title="快捷键 Ctrl+S">
          保存更改 (Ctrl+S)
        </Button>
      </div>
    </div>
  )
}

// ── ToastHost ────────────────────────────────────────────────────────────────

export interface ToastItem {
  id: string
  text: string
  kind: 'ok' | 'err' | 'info'
}

export function ToastHost({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[]
  onDismiss: (id: string) => void
}) {
  if (toasts.length === 0) return null
  const content = (
    <div className="tv3-toast-host" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`tv3-toast tv3-toast-${t.kind}`} onClick={() => onDismiss(t.id)}>
          {t.kind === 'ok' ? <IconCheck size={14} /> : t.kind === 'err' ? <IconAlert size={14} /> : null}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  )
  return typeof document !== 'undefined' && document.body ? createPortal(content, document.body) : content
}

// ── DropZone (PNG as base64, JSON as UTF-8 text) ─────────────────────────────

export interface DroppedFilePayload {
  fileName: string
  isPng: boolean
  fileBase64?: string
  jsonText?: string
}

function readFilePayload(file: File): Promise<DroppedFilePayload> {
  const isPng = /\.png$/i.test(file.name) || file.type === 'image/png'
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`读取文件失败：${file.name}`))
    if (isPng) {
      reader.onload = () => {
        const res = String(reader.result || '')
        const comma = res.indexOf(',')
        const b64 = comma >= 0 ? res.slice(comma + 1) : res
        resolve({ fileName: file.name, isPng: true, fileBase64: b64 })
      }
      reader.readAsDataURL(file)
    } else {
      reader.onload = () => {
        resolve({ fileName: file.name, isPng: false, jsonText: String(reader.result || '') })
      }
      reader.readAsText(file, 'utf-8')
    }
  })
}

export function DropZone({
  accept,
  label,
  compact = false,
  disabled = false,
  multiple = false,
  onFile,
  onFiles,
  onError,
}: {
  accept: string
  label: string
  compact?: boolean
  disabled?: boolean
  multiple?: boolean
  onFile: (payload: DroppedFilePayload) => void | Promise<void>
  onFiles?: (payloads: DroppedFilePayload[]) => void | Promise<void>
  onError?: (err: Error) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [over, setOver] = useState(false)

  const handleFiles = async (files: FileList | File[] | null) => {
    const listFiles = files ? Array.from(files) : []
    if (listFiles.length === 0 || disabled) return
    try {
      if (multiple && onFiles && listFiles.length > 1) {
        const list: DroppedFilePayload[] = []
        for (const f of listFiles) {
          list.push(await readFilePayload(f))
        }
        await onFiles(list)
        return
      }
      const file = listFiles[0]
      if (!file) return
      const payload = await readFilePayload(file)
      await onFile(payload)
    } catch (err) {
      onError?.(err instanceof Error ? err : new Error(String(err)))
    }
  }

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setOver(false)
    const dropped = Array.from(e.dataTransfer.files ?? [])
    void handleFiles(dropped)
  }

  return (
    <div
      role="button"
      tabIndex={0}
      className={`tv3-dropzone ${compact ? 'tv3-dropzone-compact' : ''} ${over ? 'tv3-dropzone-over' : ''}`}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
          e.preventDefault()
          inputRef.current?.click()
        }
      }}
      onDragOver={(e) => {
        e.preventDefault()
        if (!disabled) setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      <IconUpload size={15} />
      <span>{label}</span>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        multiple={multiple}
        className="tv3-dropzone-input"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? [])
          e.target.value = ''
          void handleFiles(picked)
        }}
      />
    </div>
  )
}

// ── Monogram Gradient Helper (artwork palette) ───────────────────────────────

const MONOGRAM_GRADIENTS = [
  'linear-gradient(135deg, #4f46e5, #7c3aed)',
  'linear-gradient(135deg, #0ea5e9, #2563eb)',
  'linear-gradient(135deg, #10b981, #0d9488)',
  'linear-gradient(135deg, #f59e0b, #ea580c)',
  'linear-gradient(135deg, #ec4899, #9333ea)',
  'linear-gradient(135deg, #6366f1, #0284c7)',
]

export function monogramGradient(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0
  }
  return MONOGRAM_GRADIENTS[Math.abs(hash) % MONOGRAM_GRADIENTS.length] ?? MONOGRAM_GRADIENTS[0]!
}
