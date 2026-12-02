import Image from 'next/image';
import Link from 'next/link';
import mark from './turing-drive-mark.png';

type BrandLogoProps = {
  variant?: 'light' | 'dark';
  showProduct?: boolean;
  href?: string;
  className?: string;
};

type AccsysWordmarkProps = {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  variant?: 'default' | 'light';
  className?: string;
};

/**
 * Custom corporate logotype for ACCSYS — color-matched directly to the Turing Drive mark (#265BA5),
 * using heavy geometric strokes and a 7° forward motion slant echoing the mark's sweeping arch.
 */
export function AccsysWordmark({
  size = 'md',
  variant = 'default',
  className = '',
}: AccsysWordmarkProps) {
  const sizeClass: Record<NonNullable<AccsysWordmarkProps['size']>, string> = {
    xs: 'text-[11px] tracking-[0.035em]',
    sm: 'text-[15.5px] tracking-[0.045em]',
    md: 'text-[17px] tracking-[0.05em]',
    lg: 'text-[23px] tracking-[0.055em]',
  };

  if (variant === 'light') {
    return (
      <span
        className={`inline-block select-none -skew-x-[7deg] font-sans font-black leading-none text-white ${sizeClass[size]} ${className}`}
      >
        ACCSYS
      </span>
    );
  }

  return (
    <span
      className={`inline-block select-none -skew-x-[7deg] bg-gradient-to-r from-[#1D4B8F] via-[#265BA5] to-[#1964C8] bg-clip-text font-sans font-black leading-none text-transparent print:bg-none print:text-[#265BA5] ${sizeClass[size]} ${className}`}
    >
      ACCSYS
    </span>
  );
}

export function BrandLogo({
  variant = 'dark',
  showProduct = true,
  href = '/dashboard',
  className = '',
}: BrandLogoProps) {
  const isLight = variant === 'light';
  const markSize = href ? 'h-6 w-8' : 'h-8 w-10';

  const content = (
    <div className={`inline-flex items-center gap-2 ${className}`}>
      <div
        className={`flex shrink-0 items-center justify-center ${
          isLight ? 'rounded-lg bg-white p-1' : ''
        } ${markSize}`}
        aria-hidden
      >
        <Image
          src={mark}
          alt=""
          className={`h-full w-full object-contain ${isLight ? '' : 'mix-blend-multiply'}`}
          sizes="40px"
          loading="eager"
        />
      </div>
      {showProduct && (
        <AccsysWordmark
          size={href ? 'md' : 'lg'}
          variant={isLight ? 'light' : 'default'}
        />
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
