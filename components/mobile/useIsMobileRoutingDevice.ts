import { useEffect, useState } from 'react';
import { isMobileRoutingViewport } from '../../utils/liveNavigation';

function readIsMobileRoutingDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const width = window.innerWidth;
  const coarse =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;
  return isMobileRoutingViewport(width, coarse);
}

/**
 * Reactive hook enforcing mobile-only GPS routing & offline pack availability.
 * Desktop viewports (>= 1024px with fine pointer) always return false.
 */
export function useIsMobileRoutingDevice(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => readIsMobileRoutingDevice());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setIsMobile(readIsMobileRoutingDevice());

    const mqWidth = window.matchMedia('(max-width: 1023px)');
    const mqCoarse = window.matchMedia('(pointer: coarse) and (max-width: 1279px)');

    update();
    window.addEventListener('resize', update);
    mqWidth.addEventListener?.('change', update);
    mqCoarse.addEventListener?.('change', update);

    return () => {
      window.removeEventListener('resize', update);
      mqWidth.removeEventListener?.('change', update);
      mqCoarse.removeEventListener?.('change', update);
    };
  }, []);

  return isMobile;
}
