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
  showProduct: _showProduct = true,
  href = '/dashboard',
  className = '',
}: BrandLogoProps) {
  const isLight = variant === 'light';
  const markClass = isLight ? '' : 'ring-1 ring-slate-200';
  const boxSize = href ? 'h-9 w-9 p-1.5' : 'h-12 w-12 p-2 shadow-sm';

  const content = (
    <div className={`inline-flex items-center ${className}`}>
      <div
        className={`flex shrink-0 items-center justify-center rounded-xl bg-white ${boxSize} ${markClass}`}
      >
        <Image
          src={mark}
          alt="ACCSYS"
          className="h-full w-full object-contain"
          sizes={href ? '36px' : '48px'}
          loading="eager"
        />
      </div>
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
