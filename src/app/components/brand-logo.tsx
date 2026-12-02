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
  const boxSize = href ? 'h-9 w-9 p-1.5' : 'h-10 w-10 p-1.5 shadow-sm';

  const content = (
    <div className={`inline-flex items-center gap-2.5 ${className}`}>
      <div
        className={`flex shrink-0 items-center justify-center rounded-lg bg-white ${boxSize} ${markClass}`}
        aria-hidden
      >
        <Image
          src={mark}
          alt=""
          className="h-full w-full object-contain"
          sizes="40px"
          loading="eager"
        />
      </div>
      {showProduct && (
        <span className={`font-mono text-base font-bold tracking-tight ${titleClass}`}>
          ACCSYS
        </span>
      )}
    </div>
  );

  if (href) {
    return (
      <Link href={href} aria-label="ACCSYS" className="inline-flex shrink-0">
        {content}
      </Link>
    );
  }

  return content;
}
