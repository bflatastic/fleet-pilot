// Settings → Phone access: pairing the iPhone app (mobile/) and the devices already paired.

import { X } from 'lucide-react'
import { useMemo } from 'react'
import { encode } from 'uqr'

import { pairingLink, type AppState } from '../../../shared/api'
import { ago, clock } from '../lib/format'
import { send } from '../lib/store'
import { Badge, SettingRow } from './ui'

/** A QR code as one SVG path, black on white so any camera reads it in either theme. */
function Qr({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { size, data } = encode(text, { border: 2 })
    return { size, path: data.flatMap((row, y) => row.flatMap((on, x) => (on ? [`M${x} ${y}h1v1h-1z`] : []))).join('') }
  }, [text])
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="size-40 shrink-0 rounded-md bg-white" shapeRendering="crispEdges" role="img" aria-label="Pairing QR code">
      <path d={path} fill="#000" />
    </svg>
  )
}

export function IPhoneApp({ s }: { s: Pick<AppState, 'devices' | 'pairing' | 'remote'> }) {
  const { pairing, remote } = s
  return (
    <>
      <SettingRow
        title="iPhone app"
        description="The Fleet Pilot app for iPhone, with native notifications. It reaches this computer through Tailscale, like the phone page, and pairs once with a code shown here."
      >
        {pairing ? (
          <button className="btn btn-sm" onClick={() => send({ type: 'cancelPairing' })}>Cancel</button>
        ) : (
          <button className="btn btn-sm" onClick={() => send({ type: 'startPairing' })}>Pair an iPhone</button>
        )}
      </SettingRow>
      {pairing && (
        <div className="flex items-center gap-5 pb-3 max-md:flex-col max-md:items-start">
          {remote.url && <Qr text={pairingLink(remote.url, pairing.code)} />}
          <div className="space-y-2 text-sm">
            <div>{remote.url ? 'Open the Fleet Pilot app on the iPhone and scan this, or enter:' : 'Open the app and enter this computer’s Tailscale address and the code:'}</div>
            {remote.url && <div className="font-mono text-xs">{remote.url}</div>}
            <div className="font-mono text-3xl tracking-[0.3em]">{pairing.code}</div>
            <div className="faint text-xs">Good once, until {clock(pairing.expires)}.</div>
          </div>
        </div>
      )}
      {s.devices.map((d) => (
        <div key={d.id} className="flex items-center gap-3 py-1.5 text-sm">
          <span className="min-w-0 flex-1 truncate">{d.name}</span>
          {d.push && <Badge tone="ghost">Notifications</Badge>}
          <span className="faint text-xs">paired {ago(d.pairedAt)}</span>
          <button className="btn btn-ghost btn-xs btn-square" title="Remove" aria-label={`Remove ${d.name}`} onClick={() => send({ type: 'removeDevice', id: d.id })}>
            <X size={13} />
          </button>
        </div>
      ))}
    </>
  )
}
