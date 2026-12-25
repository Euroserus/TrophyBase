import type { ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { useAccount } from "../lib/account.ts";
import { atScoringPc, onScoringPc } from "../lib/place.ts";
import { Icon, type IconName } from "../ui.tsx";

/** The bar of every page outside a competition. On a phone its links are tabs at the bottom, like those of a competition. */
export function SiteBar({ children }: { children?: ReactNode }) {
  const { phase, account } = useAccount();
  const [path] = useLocation();
  const all: { to: string; label: string; icon: IconName; show: boolean }[] = [
    { to: "/app", label: "Home", icon: "home", show: true },
    { to: "/new", label: "New", icon: "plus", show: !onScoringPc || atScoringPc },
    { to: "/account", label: account ? "Account" : "Sign in", icon: "user", show: phase !== "off" },
    { to: "/admin", label: "Admin", icon: "verified", show: !!account?.admin },
  ];
  const nav = all.filter((n) => n.show);
  return (
    <header className="bar">
      <div className="bar-in">
        <div className="bar-id">
          <Link href="/app" className="bar-brand">
            <img src="/icon.svg" alt="" width="28" height="28" />
            TrophyBase
          </Link>
        </div>
        {nav.length > 1 ? (
          <nav className="nav" aria-label="TrophyBase">
            {nav.map((n) => (
              <Link key={n.to} href={n.to} className="nav-item" aria-current={path === n.to ? "page" : undefined}>
                <Icon name={n.icon} />
                <span>{n.label}</span>
              </Link>
            ))}
          </nav>
        ) : null}
        {children ? <div className="bar-end">{children}</div> : null}
      </div>
    </header>
  );
}
