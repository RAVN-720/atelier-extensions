import { useId } from 'react'

/**
 * The Atelier sprite — a flat cloud blob in the bloub style
 * (https://bloub.vercel.app/): one solid silhouette, eyes and mouth
 * punched out as holes. Mood drives the cutouts and posture:
 *   idle     breathing bob, periodic blink
 *   thinking eyes squint up-left, floating thought dots, slow tilt
 *   talking  mouth hole chatters, brisk bob
 *   happy    ^^ crescent eyes, open mouth, one-shot pop
 *   sad      droopy eyes, slumped body, frown
 */

export type SpriteMood = 'idle' | 'thinking' | 'talking' | 'happy' | 'sad'

export function ClaySprite({ mood = 'idle', size = 40 }: { mood?: SpriteMood; size?: number }) {
  // Mask ids are document-global: each instance needs its own so moods
  // don't leak between sprites on the same page.
  const maskId = useId()

  return (
    <svg
      className="sprite"
      data-mood={mood}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
          <rect width="48" height="48" fill="white" />

          {/* round eyes (capsule cutouts, slightly tilted like the reference) */}
          <g className="sprite-eyes">
            <rect className="sprite-eye" x="19.6" y="14.6" width="4.6" height="9.6" rx="2.3" transform="rotate(7 21.9 19.4)" fill="black" />
            <rect className="sprite-eye" x="29" y="13.4" width="4.6" height="9.6" rx="2.3" transform="rotate(7 31.3 18.2)" fill="black" />
          </g>

          {/* happy ^^ crescent eyes */}
          <g className="sprite-eyes-happy" stroke="black" strokeWidth="3.4" strokeLinecap="round" fill="none">
            <path d="M15.5 22 Q19 17.8 22.5 22" />
            <path d="M25.5 21.2 Q29 17 32.5 21.2" />
          </g>

          {/* mouth cutouts, one per mood */}
          <ellipse className="sprite-mouth sprite-mouth-happy" cx="24" cy="30" rx="4.4" ry="3.4" fill="black" />
          <circle className="sprite-mouth sprite-mouth-o" cx="24.5" cy="29.5" r="2.1" fill="black" />
          <ellipse className="sprite-mouth sprite-mouth-talk" cx="24" cy="30" rx="3.4" ry="2.6" fill="black" />
          <path className="sprite-mouth sprite-mouth-sad" d="M20.5 31.5 Q24 28.5 27.5 31.5" stroke="black" strokeWidth="2.6" strokeLinecap="round" fill="none" />
        </mask>
      </defs>

      <g className="sprite-body">
        {/* cloud silhouette: overlapping discs, single color */}
        <g fill="currentColor" mask={`url(#${maskId})`}>
          <circle cx="17" cy="20.5" r="10.5" />
          <circle cx="30" cy="17.5" r="9.5" />
          <circle cx="37" cy="27" r="8" />
          <circle cx="24" cy="30" r="13" />
          <circle cx="12" cy="30" r="9" />
        </g>
      </g>

      {/* thinking dots drift up beside the blob */}
      <g className="sprite-thoughts" fill="currentColor">
        <circle className="sprite-thought t1" cx="41" cy="10" r="1.5" />
        <circle className="sprite-thought t2" cx="44.5" cy="5.5" r="2.1" />
      </g>
    </svg>
  )
}
