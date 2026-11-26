export function How() {
  return (
    <div className="page">
      <div className="page-h">
        <h1>Locked bags still earn</h1>
        <p>
          Clanker v5 coins send part of every trade's tax to holders. When coins sit in a normal locker, the locker is
          the holder and nobody collects. Clank Vault collects its own dividends and splits them between locks by how
          many coins each one holds.
        </p>
      </div>

      <div className="vs">
        <div className="them">
          <h3>Normal locker</h3>
          <ul>
            <li>The locker contract is the holder on paper</li>
            <li>Dividends pile up where nobody can claim them</li>
            <li>The longer you lock, the more you give up</li>
          </ul>
        </div>
        <div className="us">
          <h3>Clank Vault</h3>
          <ul>
            <li>The vault claims its dividends and credits every lock</li>
            <li>Claim ETH any time while your coins stay locked</li>
            <li>No owner, no admin, no upgrades, 0% fee</li>
          </ul>
        </div>
      </div>

      <div className="faq">
        <details open>
          <summary>Can anyone pull my coins early?</summary>
          <p>
            No. The vault has no owner, admin, pause or upgrade. Only the lock's owner can withdraw, and only what the
            schedule has unlocked.
          </p>
        </details>
        <details>
          <summary>How does launching work?</summary>
          <p>
            The Launch page creates your coin on Clanker v5 and makes your first buy in the same transaction. You can
            lock or vest any part of that buy for 30 to 90 days; the rest goes to your wallet. Creator fees reach you
            through Clanker as usual.
          </p>
        </details>
        <details>
          <summary>What's the difference between lock and vest?</summary>
          <p>
            Lock: everything unlocks on the end date, and you can extend it. Vest: coins unlock a little every second
            until the end, and you can withdraw what's unlocked. Coins still in the vault keep earning either way.
          </p>
        </details>
        <details>
          <summary>How much do I earn?</summary>
          <p>
            Your share of the dividends the vault receives for that coin, by how many coins you have locked. Dividends
            from before your lock started go to the lockers who were there.
          </p>
        </details>
        <details>
          <summary>My lock is tiny. Does it still earn?</summary>
          <p>
            Yes. Clanker checks the vault's total holding against the dividend minimum, not each lock. Once the vault
            clears it, every lock earns.
          </p>
        </details>
        <details>
          <summary>Does the vault take a fee?</summary>
          <p>
            No. Coins launched from this site may send a small share of the trade tax to the platform, and the launch
            page shows it before you sign.
          </p>
        </details>
        <details>
          <summary>What can go wrong?</summary>
          <p>
            Clanker's dividend admin can exclude or redirect an address. If that happened to the vault, new dividends
            would stop, but locked coins would be untouched. Smart contracts can have bugs: the vault is tested against
            live Clanker contracts on a Base fork, but it hasn't been audited.
          </p>
        </details>
      </div>
    </div>
  );
}
