type BrandProps = {
  compact?: boolean;
};

export function Brand({ compact = false }: BrandProps) {
  return (
    <svg
      aria-hidden="true"
      className={compact ? 'brand-mark brand-mark--compact' : 'brand-mark'}
      fill="none"
      focusable="false"
      height="48"
      viewBox={compact ? '0 0 48 48' : '0 0 145 48'}
      width={compact ? '48' : '145'}
      xmlns="http://www.w3.org/2000/svg"
    >
      <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="4">
        <path d="M9 10h16c6.075 0 11 4.925 11 11" />
        <path d="M39 18H24c-6.627 0-12 5.373-12 12s5.373 12 12 12h15" />
        <path d="M9 38h13c6.627 0 12-5.373 12-12s-5.373-12-12-12H9" />
      </g>
      {!compact && (
        <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.5" transform="translate(55 14)">
          <path d="M13 2H4.5L2 4.5V8l2.5 2.5h6L13 13v3.5L10.5 19H2" />
          <path d="M17 2h14M24 2v17" />
          <path d="M35 2v17h13" />
          <path d="M52 2h14M59 2v17" />
          <path d="M70 2v17M84 2v17M70 10.5h14" />
        </g>
      )}
    </svg>
  );
}
