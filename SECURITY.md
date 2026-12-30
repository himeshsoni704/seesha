# Security

## Test mode, discovery and the data channel

- `--no-pin` removes pairing. The exchange uses a public key, so **anyone on the network can view the shared screen and audio, read and send text, and join while you share**. It is off by default, never available with `--gateway`, and the desktop page and terminal warn about it.
- Discovery answers UDP 8787 broadcasts from private addresses with this computer's name and address, in both modes. Anyone on the LAN can learn that Mira is running.
- **Keep accepting devices** reuses one code for the whole share, so anyone who has it can join later. It is off by default with a code.
- Text crosses the encrypted data channel only when someone presses Send, is shown as plain text and is never put on the clipboard without a press.
- Reports written by the desktop contain statistics only. The local page may write `.csv` files into `reports/`, with a restricted file name and a 2 MB limit.

Mira is experimental. The following guidance covers LAN mode. For the optional HTTPS gateway, review the separate deployment trust model in deploy/README.md. Test only on trusted private Wi-Fi with non-sensitive content. Do not forward TCP 8787, run a public proxy or use a public hotspot. Private addresses can include VPNs and routed subnets. Restrict the host firewall to the intended LAN. WebRTC may consider other interfaces.

The 128-bit code is a bearer credential. Share it privately and avoid showing it in recordings. Anyone who sees it during pairing can race the intended viewer. It never travels in the signalling request. There is no persistent identity or second confirmation. Stop the share and generate a fresh code if in doubt.

HTTP reveals timing, sizes and endpoints. SDP is authenticated and encrypted inside the payload. Local processes are trusted. LAN peers can interrupt pairing or exhaust the queue. There is no guarantee against denial of service. The custom HTTP subset and protocol have not received independent security review.

The Android app permits cleartext transport for encrypted signalling. Its JavaScript bridge is restricted to packaged pages, numeric RFC 1918 addresses, two operations and a fixed port. Do not add remote navigation, external frames or untrusted scripts to this WebView.

Use **Stop** in the sender or the browser's stop-sharing control to end capture. The sender also checks the local service every three seconds after pairing. Browser timer throttling can delay detection of a stopped process.

Report vulnerabilities privately through GitHub security advisories if available. Otherwise contact the repository owner privately to agree on a secure channel. Never post pairing codes, raw SDP, network addresses or screen recordings in public issues.

## Phone sharing and `--view`

While a phone is sharing it listens on TCP and UDP 8787 of the local network. Peers must have private addresses, and the offer and answer are sealed with the pairing code shown on the phone. "No pairing code" removes that protection. Android shows its own capture permission dialog every time.

`mira-desktop --view <address>` forwards only the invitation calls, and only to the address given on the command line.
