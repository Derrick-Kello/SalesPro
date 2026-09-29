// Short UI sounds made with the Web Audio API: no audio files to download or
// cache, so they work offline in the PWA too.

const MUTE_KEY = 'pos.soundMuted'

let ctx = null

function audioContext() {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext || window.webkitAudioContext
  if (!Ctor) return null
  if (!ctx) ctx = new Ctor()
  // Browsers start the context suspended until a user gesture; taps and
  // scanner keystrokes count, so resuming here is enough.
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

export function isSoundMuted() {
  try { return localStorage.getItem(MUTE_KEY) === '1' } catch { return false }
}

export function setSoundMuted(muted) {
  try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0') } catch { /* private mode */ }
}

/** A bright two-note ping for "item added to cart". */
export function playAddPing() {
  if (isSoundMuted()) return
  const ac = audioContext()
  if (!ac) return
  try {
    const now = ac.currentTime
    const gain = ac.createGain()
    gain.connect(ac.destination)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(0.25, now + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28)

    // Two quick sine notes a fifth apart read as a "ping" rather than a beep.
    ;[[1318.5, 0], [1975.5, 0.06]].forEach(([freq, delay]) => {
      const osc = ac.createOscillator()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, now + delay)
      osc.connect(gain)
      osc.start(now + delay)
      osc.stop(now + 0.3)
    })
  } catch {
    // Sound is a nicety; never let it break a sale.
  }
}
