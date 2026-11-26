export function How() {
  return (
    <div className="page prose">
      <div className="eyebrow">How it works</div>
      <h2 style={{ fontSize: "clamp(40px, 6vw, 60px)", marginTop: 0 }}>
        The vault is the holder. <em className="gold">You get paid.</em>
      </h2>
      <p>
        Clanker v5 tokens charge a small tax on every buy and sell, and the creator chooses how much of it goes to
        holders. Those dividends go to whoever holds the tokens. When tokens sit in an ordinary locker, the locker is
        the holder, so its dividends build up where nobody can claim them.
      </p>
      <p>
        <strong>Clank Vault is built to claim them.</strong> The vault collects its own dividends from the token's
        Clanker dividend contract and credits them to every lock in proportion to the tokens it still holds. You
        claim your share in ETH whenever you like, and your tokens stay locked.
      </p>

      <h2>Launching</h2>
      <p>
        The Launch page creates your token on Clanker v5 and makes your first buy in the same transaction. You can
        lock or vest any part of that buy for 30 to 90 days. The rest goes straight to your wallet. Your creator fees
        go to you through Clanker as usual.
      </p>

      <h2>Lock vs. vest</h2>
      <p>
        <strong>Lock</strong>: everything unlocks on the end date, and you can extend it. <strong>Vest</strong>:
        tokens unlock steadily from start to end, and you can withdraw what has unlocked at any time. Tokens left in
        the vault keep earning in both modes.
      </p>

      <h2>FAQ</h2>
      <div className="faq">
        <details>
          <summary>Can anyone take my locked tokens out early?</summary>
          <p>
            No. The vault has no owner, admin, pause or upgrade. Only the lock's owner can withdraw, and only what the
            schedule has unlocked.
          </p>
        </details>
        <details>
          <summary>What do I earn?</summary>
          <p>
            Your share of the dividends the vault receives for that token, by the tokens you have locked. Dividends
            that came in before your lock started go to the lockers who were there.
          </p>
        </details>
        <details>
          <summary>What if my lock is below the token's dividend minimum?</summary>
          <p>
            Clanker checks the vault's total holding, not each lock. Once the vault holds more than the minimum, every
            lock earns, however small.
          </p>
        </details>
        <details>
          <summary>Does the vault take a fee?</summary>
          <p>
            No. 100% of the dividends go to lockers. Tokens launched from this site may send a small share of the
            trade tax to the platform, and the launch summary shows it.
          </p>
        </details>
        <details>
          <summary>What are the risks?</summary>
          <p>
            Clanker's dividend admin can exclude an address from dividends or redirect where they go. If that happened
            to the vault, new dividends would stop, but your locked tokens would be untouched. Smart contracts can have
            bugs. The vault has been tested against the live Clanker contracts on a Base fork but has not been
            audited.
          </p>
        </details>
      </div>
    </div>
  );
}
