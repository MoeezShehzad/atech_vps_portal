import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import atcLogo from '../../assets/ATC_Logo.png';
import NetworkMap from './NetworkMap';
import './auth.css';

/**
 * Page frame shared by sign in, sign up, email verification and password reset:
 * dotted ground + routing map, header, one card, and the consent line under the card.
 */
export default function AuthShell({
  children,
  pulseKey = 0,
  showConsent = true,
}: {
  children: ReactNode;
  pulseKey?: number;
  showConsent?: boolean;
}) {
  const columnRef = useRef<HTMLDivElement>(null);
  const [booting, setBooting] = useState(true);

  useEffect(() => {
    let r2 = 0;
    const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => setBooting(false)); });
    return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
  }, []);

  return (
    <div className="atc-auth" data-booting={booting ? '' : undefined}>
      <NetworkMap clearRef={columnRef} pulseKey={pulseKey} />

      <header className="atc-head">
        <Link to="/" className="atc-brand">
          <img src={atcLogo} alt="" />
          <span>
            <b>Analytical Technical Consulting</b>
            <small>Cloud console</small>
          </span>
        </Link>
        <Link to="/" className="atc-back" aria-label="Back to website">
          <ArrowLeft size={15} /> <span>Website</span>
        </Link>
      </header>

      <main className="atc-main">
        <div className="atc-column" ref={columnRef}>
          <div className="atc-card">{children}</div>
          {showConsent && (
            <p className="atc-consent">
              By continuing, you agree to our <Link to="/Terms&Conditions">Terms and Conditions</Link> and confirm that
              you have read our <Link to="/privacy">Privacy Policy</Link> and <Link to="/refund-policy">Refund Policy</Link>.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
