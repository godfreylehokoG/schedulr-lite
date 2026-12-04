import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface AppNavbarProps {
  mode?: 'patient' | 'owner';
  publicUrl?: string;
}

export function AppNavbar({ mode = 'patient', publicUrl }: AppNavbarProps) {
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const isFindMyDoc = location.pathname.startsWith('/find-my-doc');
  const isLocal = typeof window !== 'undefined' && ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname);

  useEffect(() => setMobileOpen(false), [location.pathname]);

  const links = mode === 'owner'
    ? [
        { label: 'Dashboard', to: '/owner', active: location.pathname.startsWith('/owner') },
        ...(publicUrl ? [{ label: 'Patient booking page', to: publicUrl, active: false }] : []),
        { label: 'Find a doctor', to: '/find-my-doc', active: isFindMyDoc },
      ]
    : [
        { label: 'Find a doctor', to: '/find-my-doc', active: isFindMyDoc },
        { label: 'For practices', to: '/owner', active: location.pathname.startsWith('/owner') },
      ];

  if (isLocal && !location.pathname.startsWith('/demo')) {
    links.push({ label: 'Try local demo', to: '/demo', active: false });
  }

  return <header className="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/90">
    <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4">
      <Link to="/find-my-doc" className="flex shrink-0 items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Artemis Booking home">
        <img src="/Artemis%20logo.png" alt="" className="h-10 w-10 rounded-lg bg-[#eeeff4] object-contain" />
        <span className="text-base font-semibold tracking-tight text-foreground">Artemis <span className="font-normal text-muted-foreground">Booking</span></span>
      </Link>

      <nav aria-label="Main navigation" className="hidden items-center gap-1 md:flex">
        {links.map((link) => <NavLink key={link.label} {...link} />)}
      </nav>

      <Button
        type="button"
        variant="outline"
        size="icon"
        className="md:hidden"
        aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
        aria-expanded={mobileOpen}
        aria-controls="mobile-main-navigation"
        onClick={() => setMobileOpen((open) => !open)}
      >
        {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
      </Button>
    </div>

    {mobileOpen ? <nav id="mobile-main-navigation" aria-label="Mobile navigation" className="border-t border-border bg-background px-4 py-3 md:hidden">
      <div className="mx-auto flex max-w-6xl flex-col gap-1">
        {links.map((link) => <NavLink key={link.label} {...link} mobile />)}
      </div>
    </nav> : null}
  </header>;
}

function NavLink({
  label,
  to,
  active,
  mobile = false,
}: {
  label: string;
  to: string;
  active: boolean;
  mobile?: boolean;
}) {
  return <Link
    to={to}
    aria-current={active ? 'page' : undefined}
    className={`rounded-md px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
      active ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'
    } ${mobile ? 'block w-full' : ''}`}
  >{label}</Link>;
}
