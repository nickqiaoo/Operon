import { useEffect, useRef, type RefObject } from 'react'
import type { VoiceCall } from '@/lib/voice'
import { createOrbRenderer } from './voice-orb-shader'

type Mode = 'listening' | 'thinking' | 'muted'

const fallback = 'radial-gradient(ellipse 120% 80% at 25% 0%, #3568e9 15%, #7199fa 70%, #eff4ff 95%, #bbcaff 130%)'

/** Keep animation and audio sampling outside the composer's React render cycle. */
export function VoiceOrb({ call, mode }: { call: RefObject<VoiceCall | null>; mode: Mode }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current!
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let renderer = createOrbRenderer(canvas)
    let frame = 0,
      last = 0,
      time = 0
    let mic = 0,
      playback = 0,
      brightness = 0
    let intro = 1,
      thinking = 0,
      muted = 0
    let still = ''

    function animate(now: number) {
      frame = requestAnimationFrame(animate)
      const elapsed = now - last
      if (elapsed < (reduced.matches ? 100 : 32)) return
      const dt = Math.min(elapsed, 80) / 1000
      last = now
      const base = canvas.dataset.mode
      const audio = call.current?.sampleAudio()
      const input = base === 'muted' ? 0 : (audio?.input?.volume ?? 0)
      const output = audio?.output?.volume ?? 0
      // A fast attack and slower release bridge individual syllables.
      const smooth = (value: number, target: number) =>
        value + (target - value) * (1 - Math.exp(-dt * (target > value ? 23 : 6)))
      mic = smooth(mic, input)
      playback = smooth(playback, output)
      brightness = smooth(
        brightness,
        Math.max(input * (audio?.input?.brightness ?? 0), output * (audio?.output?.brightness ?? 0)),
      )
      const phase = playback > 0.07 ? 'speaking' : mic > 0.07 && base !== 'muted' ? 'hearing' : base
      if (canvas.dataset.phase !== phase) canvas.dataset.phase = phase
      if (reduced.matches && still === phase) return
      still = reduced.matches ? (phase ?? '') : ''
      const blend = (value: number, on: boolean) => (reduced.matches ? Number(on) : smooth(value, Number(on)))
      intro = reduced.matches ? 0 : smooth(intro, 0)
      thinking = blend(thinking, phase === 'thinking')
      muted = blend(muted, phase === 'muted')
      const energy = Math.max(mic, playback)
      time += dt * (0.65 + 1.4 * intro + 0.65 * thinking + 1.8 * energy) * (1 - muted)
      if (renderer) {
        if (reduced.matches) renderer.draw(0, 0, phase === 'speaking' ? 0.7 : 0, 0, intro, thinking, muted)
        else renderer.draw(time, mic, playback, brightness, intro, thinking, muted)
      } else {
        canvas.style.background = fallback
        canvas.style.transform = reduced.matches ? 'none' : `rotate(${8 * Math.sin(time)}deg)`
        canvas.style.filter = `saturate(${1 - 0.9 * muted}) brightness(${1 + 0.08 * thinking + 0.1 * energy})`
        canvas.style.opacity = String(1 - 0.4 * intro)
      }
    }

    function lost(event: Event) {
      event.preventDefault()
      renderer = undefined
      still = ''
    }
    function restored() {
      canvas.removeAttribute('style')
      renderer = createOrbRenderer(canvas)
      still = ''
    }
    canvas.addEventListener('webglcontextlost', lost)
    canvas.addEventListener('webglcontextrestored', restored)
    frame = requestAnimationFrame(animate)
    return () => {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.removeEventListener('webglcontextrestored', restored)
      renderer?.dispose()
    }
  }, [call])

  return (
    <canvas
      ref={ref}
      width={192}
      height={192}
      aria-hidden="true"
      data-mode={mode}
      className="block size-[min(92px,16vh)] shrink-0 rounded-full"
    />
  )
}
