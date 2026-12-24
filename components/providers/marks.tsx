/**
 * One-colour marks for the ways to run a node, drawn in the text colour; size them with `className`. Apple's is from
 * apple.com's global nav and NVIDIA's from its brand file, used to name the hardware (public/logos/SOURCES.md).
 */
type MarkProps = { className?: string };

export function AppleMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 12 14 17" className={className} aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="m13.0729 17.6825a3.61 3.61 0 0 0 -1.7248 3.0365 3.5132 3.5132 0 0 0 2.1379 3.2223 8.394 8.394 0 0 1 -1.0948 2.2618c-.6816.9812-1.3943 1.9623-2.4787 1.9623s-1.3633-.63-2.613-.63c-1.2187 0-1.6525.6507-2.644.6507s-1.6834-.9089-2.4787-2.0243a9.7842 9.7842 0 0 1 -1.6628-5.2776c0-3.0984 2.014-4.7405 3.9969-4.7405 1.0535 0 1.9314.6919 2.5924.6919.63 0 1.6112-.7333 2.8092-.7333a3.7579 3.7579 0 0 1 3.1604 1.5802zm-3.7284-2.8918a3.5615 3.5615 0 0 0 .8469-2.22 1.5353 1.5353 0 0 0 -.031-.32 3.5686 3.5686 0 0 0 -2.3445 1.2084 3.4629 3.4629 0 0 0 -.8779 2.1585 1.419 1.419 0 0 0 .031.2892 1.19 1.19 0 0 0 .2169.0207 3.0935 3.0935 0 0 0 2.1586-1.1368z"
      />
    </svg>
  );
}

export function NvidiaMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 0 974.7 179.7" className={className} aria-hidden="true" focusable="false">
      <g fill="currentColor">
        <path d="M962.1,144.1v-2.7h1.7c0.9,0,2.2,0.1,2.2,1.2s-0.7,1.5-1.8,1.5H962.1 M962.1,146h1.2l2.7,4.7h2.9l-3-4.9 c1.5,0.1,2.7-1,2.8-2.5c0-0.1,0-0.3,0-0.4c0-2.6-1.8-3.4-4.8-3.4h-4.3v11.2h2.5L962.1,146 M974.7,145.1c0-6.6-5.1-10.4-10.8-10.4 s-10.8,3.8-10.8,10.4s5.1,10.4,10.8,10.4S974.7,151.7,974.7,145.1 M971.5,145.1c0.2,4.2-3.1,7.8-7.3,8c-0.1,0-0.2,0-0.3,0l0,0 c-4.4,0.2-8.1-3.3-8.3-7.7c-0.2-4.4,3.3-8.1,7.7-8.3c4.4-0.2,8.1,3.3,8.3,7.7C971.5,144.9,971.5,145,971.5,145.1z" />
        <path d="M578.2,34v118h33.3V34H578.2z M316.2,33.8v118.1h33.6V60.2l26.2,0.1c8.6,0,14.6,2.1,18.7,6.5 c5.3,5.6,7.4,14.7,7.4,31.2v53.9h32.6V86.7c0-46.6-29.7-52.9-58.7-52.9H316.2z M631.9,34v118h54c28.8,0,38.2-4.8,48.3-15.5 c7.2-7.5,11.8-24.1,11.8-42.2c0-16.6-3.9-31.4-10.8-40.6C723,37.2,705.2,34,678.6,34L631.9,34z M664.9,59.6h14.3 c20.8,0,34.2,9.3,34.2,33.5s-13.4,33.6-34.2,33.6h-14.3L664.9,59.6z M530.2,34l-27.8,93.5L475.8,34h-36l38,118h48l38.4-118H530.2z M761.6,152h33.3V34h-33.3L761.6,152z M855,34l-46.5,117.9h32.8l7.4-20.9h55l7,20.8h35.7L899.5,34H855z M876.6,55.5l20.2,55.2h-41 L876.6,55.5z" />
        <path d="M101.3,53.6V37.4c1.6-0.1,3.2-0.2,4.8-0.2c44.4-1.4,73.5,38.2,73.5,38.2S148.2,119,114.5,119 c-4.5,0-8.9-0.7-13.1-2.1V67.7c17.3,2.1,20.8,9.7,31.1,27l23.1-19.4c0,0-16.9-22.1-45.3-22.1C107.3,53.1,104.3,53.3,101.3,53.6 M101.3,0v24.2c1.6-0.1,3.2-0.2,4.8-0.3c61.7-2.1,102,50.6,102,50.6s-46.2,56.2-94.3,56.2c-4.2,0-8.3-0.4-12.4-1.1v15 c3.4,0.4,6.9,0.7,10.3,0.7c44.8,0,77.2-22.9,108.6-49.9c5.2,4.2,26.5,14.3,30.9,18.7c-29.8,25-99.3,45.1-138.7,45.1 c-3.8,0-7.4-0.2-11-0.6v21.1h170.2V0L101.3,0z M101.3,116.9v12.8c-41.4-7.4-52.9-50.5-52.9-50.5s19.9-22,52.9-25.6v14h-0.1 c-17.3-2.1-30.9,14.1-30.9,14.1S78,109,101.3,116.9 M27.8,77.4c0,0,24.5-36.2,73.6-40V24.2C47,28.6,0,74.6,0,74.6s26.6,77,101.3,84 v-14C46.5,137.8,27.8,77.4,27.8,77.4z" />
      </g>
    </svg>
  );
}

export function ChipMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <rect x="8" y="8" width="16" height="16" rx="2.5" />
        <rect x="12.5" y="12.5" width="7" height="7" rx="1" />
        <path d="M12 8V4M16 8V4M20 8V4M12 28v-4M16 28v-4M20 28v-4M8 12H4M8 16H4M8 20H4M28 12h-4M28 16h-4M28 20h-4" />
      </g>
    </svg>
  );
}

export function CloudMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <path fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" d="M9.5 24.5h13.25a5.25 5.25 0 0 0 .6-10.47 7.5 7.5 0 0 0-14.3 1.72A4.38 4.38 0 0 0 9.5 24.5Z" />
    </svg>
  );
}

export function ServerMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <rect x="5" y="6" width="22" height="8" rx="1.5" />
        <rect x="5" y="18" width="22" height="8" rx="1.5" />
        <path d="M9 10h4M9 22h4M22.5 10h.01M22.5 22h.01" strokeWidth="2" />
      </g>
    </svg>
  );
}

export function EngineMark({ className }: MarkProps) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="6" width="24" height="20" rx="2" />
        <path d="m9 13 4 3-4 3M15.5 20h7" />
      </g>
    </svg>
  );
}
