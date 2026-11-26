/** The hero's animated vault door: dividends (mint dots) flow into a locked core and keep flowing out. */
export function VaultDial() {
  const ticks = Array.from({ length: 72 }, (_, i) => i);
  const bolts = Array.from({ length: 8 }, (_, i) => i);
  return (
    <div className="dial-wrap" aria-hidden>
      <div className="dial-glow" />
      <svg viewBox="0 0 400 400">
        <defs>
          <linearGradient id="g-gold" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#fff1d2" />
            <stop offset=".45" stopColor="#e7c992" />
            <stop offset="1" stopColor="#8a6a35" />
          </linearGradient>
          <radialGradient id="g-core" cx=".4" cy=".35" r=".8">
            <stop offset="0" stopColor="#2a2519" />
            <stop offset=".7" stopColor="#0e0d0b" />
            <stop offset="1" stopColor="#060607" />
          </radialGradient>
          <radialGradient id="g-face" cx=".5" cy=".4" r=".7">
            <stop offset="0" stopColor="#1c1b20" />
            <stop offset="1" stopColor="#0a0a0c" />
          </radialGradient>
        </defs>

        {/* outer bezel */}
        <circle cx="200" cy="200" r="190" fill="none" stroke="url(#g-gold)" strokeOpacity=".35" />
        <g className="spin-slow">
          {ticks.map((i) => (
            <line
              key={i}
              x1="200"
              y1={i % 6 === 0 ? 14 : 20}
              x2="200"
              y2="28"
              stroke="#e7c992"
              strokeOpacity={i % 6 === 0 ? 0.8 : 0.25}
              strokeWidth={i % 6 === 0 ? 2 : 1}
              transform={`rotate(${i * 5} 200 200)`}
            />
          ))}
        </g>

        {/* door */}
        <circle cx="200" cy="200" r="160" fill="url(#g-face)" stroke="#e7c992" strokeOpacity=".2" />
        <g className="spin-rev">
          <circle cx="200" cy="200" r="138" fill="none" stroke="#e7c992" strokeOpacity=".22" strokeDasharray="2 10" />
          {bolts.map((i) => (
            <g key={i} transform={`rotate(${i * 45} 200 200)`}>
              <rect x="192" y="52" width="16" height="26" rx="5" fill="url(#g-gold)" opacity=".85" />
            </g>
          ))}
        </g>

        {/* handle wheel */}
        <g className="spin-mid">
          <circle cx="200" cy="200" r="96" fill="none" stroke="url(#g-gold)" strokeWidth="3" />
          {[0, 60, 120].map((a) => (
            <line
              key={a}
              x1="200"
              y1="108"
              x2="200"
              y2="292"
              stroke="url(#g-gold)"
              strokeWidth="5"
              strokeLinecap="round"
              transform={`rotate(${a} 200 200)`}
            />
          ))}
          {[0, 60, 120, 180, 240, 300].map((a) => (
            <circle key={a} cx="200" cy="104" r="8" fill="#e7c992" transform={`rotate(${a} 200 200)`} />
          ))}
        </g>

        {/* core */}
        <circle cx="200" cy="200" r="52" fill="url(#g-core)" stroke="url(#g-gold)" strokeWidth="2" />
        <path
          d="M186 196v-10a14 14 0 0 1 28 0v10"
          fill="none"
          stroke="#e7c992"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <rect x="180" y="194" width="40" height="30" rx="6" fill="url(#g-gold)" />
        <circle cx="200" cy="207" r="4" fill="#17120a" />
        <rect x="198.5" y="208" width="3" height="8" rx="1.5" fill="#17120a" />

        {/* dividends flowing out of the locked core */}
        {[0, 1, 2, 3, 4].map((i) => (
          <circle
            key={i}
            className="flow-dot"
            cx={150 + i * 25}
            cy="262"
            r="3.2"
            fill="#7ce0c3"
            style={{ animationDelay: `${i * 0.7}s` }}
          />
        ))}
      </svg>
    </div>
  );
}
