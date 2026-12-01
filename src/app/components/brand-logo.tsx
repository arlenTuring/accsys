import Image from 'next/image';
import Link from 'next/link';
import mark from './turing-drive-mark.png';

type BrandLogoProps = {
  variant?: 'light' | 'dark';
  showProduct?: boolean;
  href?: string;
  className?: string;
};

export function BrandLogo({
  variant = 'dark',
  showProduct = true,
  href = '/dashboard',
  className = '',
}: BrandLogoProps) {
  const isLight = variant === 'light';
  const markClass = isLight ? '' : 'ring-1 ring-slate-200';
  const titleClass = isLight ? 'text-white' : 'text-td-blue-dark';
  const subtitleClass = isLight ? 'text-white/75' : 'text-td-muted';
  const productClass = isLight ? 'text-white/90 bg-white/15' : 'text-td-blue bg-td-blue-light';

  const content = (
    <div className={`flex items-center gap-3 ${className}`}>
      <div
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white p-1.5 ${markClass}`}
        aria-hidden
      >
        <Image src={mark} alt="" className="h-full w-full object-contain" sizes="36px" loading="eager" />
      </div>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <span className={`truncate text-sm font-semibold tracking-tight ${titleClass}`}>
            TURING DRIVE
          </span>
          {showProduct && (
            <span className={`rounded px-1.5 py-0.5 font-mono text-xs font-semibold ${productClass}`}>
              ACCSYS
            </span>
          )}
        </div>
        <div className={`truncate text-xs ${subtitleClass}`}>台灣智慧駕駛企業營運平台</div>
      </div>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="inline-flex shrink-0">
        {content}
      </Link>
    );
  }

  return content;
}
