import { chainName } from "../chain";

export function NotLiveBanner() {
  return (
    <p className="warn banner">
      Preview: the Clank Vault contracts aren't deployed on {chainName} yet, so transactions are disabled.
    </p>
  );
}
