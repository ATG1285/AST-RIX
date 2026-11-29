/** Distinct marks for the two apps: Creator (controls) and Player (play). */

export function CreatorIcon({ size = 22, className = '' }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="ast-creator-icon" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop stopColor="#A78BFA" />
          <stop offset="1" stopColor="#6D4AFF" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="44" height="44" rx="12" fill="url(#ast-creator-icon)" />
      <path d="M26.5 8.5 15 26h8.2L20.5 39.5 34 21.5h-8.4l.9-13Z" fill="white" />
      <g stroke="white" strokeWidth="2.4" strokeLinecap="round" opacity="0.9">
        <path d="M7.5 14h4" />
        <path d="M7.5 24h6" />
        <path d="M7.5 34h4" />
      </g>
    </svg>
  )
}

export function PlayerIcon({ size = 22, className = '' }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="ast-player-icon" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop stopColor="#4ADE80" />
          <stop offset="1" stopColor="#059669" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="44" height="44" rx="12" fill="url(#ast-player-icon)" />
      <path d="M28 9 16 26h8l-2 13 14-19h-8.5L28 9Z" fill="white" />
      <circle cx="11" cy="35" r="5" fill="white" opacity="0.95" />
      <path d="m9.7 32.6 4 2.4-4 2.4v-4.8Z" fill="#059669" />
    </svg>
  )
}
