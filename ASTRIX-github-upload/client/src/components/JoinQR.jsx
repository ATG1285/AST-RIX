import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Globe2, Copy, QrCode } from 'lucide-react'
import { api, getShareOrigin } from '../api.js'
import { Modal, Button } from './UI.jsx'

/** Builds the exact URL a player opens to reach this quiz's join screen. */
export function joinUrl(origin, code) {
  if (!origin || !code) return ''
  return `${origin.replace(/\/+$/, '')}/join.html?code=${encodeURIComponent(code)}`
}

export function QRImage({ url, size = 132, className = '' }) {
  const [image, setImage] = useState('')

  useEffect(() => {
    let active = true
    setImage('')
    if (!url) return undefined
    QRCode.toDataURL(url, {
      width: size,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0b0f26ff', light: '#ffffffff' },
    }).then((dataUrl) => { if (active) setImage(dataUrl) }).catch(() => {})
    return () => { active = false }
  }, [url, size])

  if (!image) return <div className={`qr-loading ${className}`} style={{ width: size, height: size }}><QrCode size={size / 3} /></div>
  return <img className={`qr-image ${className}`} src={image} width={size} height={size} alt="Scan to join the quiz" />
}

/**
 * Full-screen-friendly QR display. Players point their camera at it and land
 * on the join screen with the access code already filled in.
 */
export function JoinQRModal({ open, onClose, code, initialOrigin }) {
  const [config, setConfig] = useState(null)
  const [origin, setOrigin] = useState(initialOrigin || '')

  useEffect(() => {
    if (!open || !code) return undefined
    let active = true
    setOrigin(initialOrigin || getShareOrigin())
    api('/config').then((cfg) => {
      if (!active) return
      setConfig(cfg)
      if (!initialOrigin) setOrigin(cfg.shareUrl || getShareOrigin())
    }).catch(() => {})
    return () => { active = false }
  }, [open, code, initialOrigin])

  const url = joinUrl(origin, code)
  const lanOrigin = getShareOrigin()
  const publicOrigin = config?.shareUrl || ''

  return (
    <Modal open={open} onClose={onClose} title="Join by QR code" size="sm">
      <div className="qr-stage">
        <QRImage url={url} size={268} />
        <div className="qr-stage-code">{code}</div>
        <p className="qr-stage-hint">Scan with any phone camera. The quiz code is already included — players only enter their name.</p>
      </div>

      {(publicOrigin || lanOrigin) && (
        <div className="qr-source-row">
          <button
            type="button"
            className={`qr-source ${origin === lanOrigin ? 'active' : ''}`}
            onClick={() => setOrigin(lanOrigin)}
          >
            <Globe2 size={14} /> LAN
          </button>
          {publicOrigin && (
            <button
              type="button"
              className={`qr-source ${origin === publicOrigin ? 'active' : ''}`}
              onClick={() => setOrigin(publicOrigin)}
            >
              <Globe2 size={14} /> Public link
            </button>
          )}
        </div>
      )}

      <label className="qr-url-label" htmlFor="qr-join-url">Link in this QR code</label>
      <input
        id="qr-join-url"
        className="qr-url-input"
        value={origin}
        onChange={(event) => setOrigin(event.target.value)}
        placeholder="https://… or http://192.168.x.x:3001"
        spellCheck={false}
      />
      {url && <div className="qr-url-preview">{url}</div>}

      <div className="qr-modal-actions">
        <Button variant="soft" onClick={() => navigator.clipboard?.writeText(url)} disabled={!url}><Copy size={14} /> Copy link</Button>
        <Button onClick={onClose}>Done</Button>
      </div>
    </Modal>
  )
}
