# Getting started with Crossbill

This folder holds everything needed to put Crossbill on your own iPhone: a Bitcoin wallet for the BLAKE2b chain that talks only to your own Bitcoin Knots node, over Tor, and keeps seed words in the iPhone Keychain behind Face ID. It works alongside [Shrike](https://shrikewallet.com/) on a computer and finds wallets you already use there.

**It hasn't been audited.** Use small amounts until you trust it, and keep your seed words on paper.

Plan on about an hour the first time, most of it waiting for downloads.

## What you need

- **A Mac** with enough free space for Xcode (it's a large download).
- **An iPhone** with a passcode and Face ID or Touch ID, and a cable to connect it to the Mac.
- **An Apple ID.** A free one works, but the app stops opening after 7 days until you install it again from the Mac (see [Keeping it running](#keeping-it-running)). A paid Apple Developer account, 99 USD a year, makes that a year.
- **A Bitcoin Knots node that follows the BLAKE2b chain,** reachable over Tor, with an RPC user and password. That means Bitcoin Knots 29.4.1 or later. The pre-RDTS Knots flavor and Bitcoin Core follow the SHA256 chain instead. Step 5 shows how on StartOS.
- **Seed words** for a wallet you already use in Shrike, or nothing, and the app makes a new wallet.

## Step 1: Install Xcode

1. Open the **App Store** on the Mac, search for **Xcode**, and install it.
2. Open Xcode once. Accept the license, and if it asks which platforms to install, include **iOS**. You don't need to wait for the simulators to finish downloading.
3. Quit Xcode.

## Step 2: Run the setup script

If you're reading this on GitHub, get the folder first: click the green **Code** button, then **Download ZIP**, and double-click the zip in your Downloads folder.

1. Open **Terminal** (in Applications, Utilities).
2. Type `cd ` (with a space after it), drag this folder from Finder onto the Terminal window, and press Return.
3. Type `./setup.sh` and press Return. If Terminal says permission denied, type `bash setup.sh` instead.

The script checks Xcode, installs Node.js and CocoaPods if they're missing (through Homebrew, which asks for your Mac password once), builds the app, downloads the Tor library and opens the project in Xcode.

Partway through it asks for a **bundle ID**: the name Apple knows the app by. Type something that's yours, such as `com.yourname.crossbill`, using only letters, numbers, dots and dashes.

If the script stops with a message, it says what to do. Follow it and run `./setup.sh` again.

## Step 3: Sign the app in Xcode

1. If Xcode offers to **Update to recommended settings**, choose **Cancel**.
2. Open **Xcode, Settings, Accounts**, click **+**, and sign in with your Apple ID.
3. In the left sidebar, click **App** (the blue icon at the top). Under Targets, click **App**, then the **Signing & Capabilities** tab.
4. Tick **Automatically manage signing** and choose your Apple ID under **Team** (it says Personal Team for a free account).
5. Under Targets, click **ShrikeWidgets** (the widgets) and choose the same team there.

Red errors such as "Your team has no devices" or "No profiles for ..." are normal at this point. They clear once your iPhone is connected in step 4.

## Step 4: Put it on your iPhone

1. Connect the iPhone and unlock it. If it asks **Trust This Computer?**, tap Trust.
2. At the top of the Xcode window, click the device name (it may say Any iOS Device) and choose your iPhone. The first time, Xcode spends a minute or two preparing it.
3. Back in Signing & Capabilities, click **Try Again** if errors are still showing.
4. Turn on **Developer Mode** on the iPhone: Settings, Privacy & Security, Developer Mode (at the bottom). The iPhone restarts; unlock it and tap Turn On. If Developer Mode isn't listed, press Run in Xcode once and it appears.
5. At the top of the window, check **App** is chosen next to your iPhone's name (not ShrikeWidgets), then press **Run** (the play button at the top left).
6. If the iPhone says **Untrusted Developer**, go to Settings, General, VPN & Device Management, tap your Apple ID, and tap Trust. Then press Run again.

Yellow warnings in Xcode come from the libraries the app uses and can be ignored. A red error stops the build: copy its text when asking for help.

## Step 5: Connect your node

The app needs four things from your node: its RPC address, a port, a user and a password. A phone can't read the node's cookie file, so it needs a user of its own.

### On StartOS

1. Open the **Bitcoin Knots** service, then **Actions & Config**, and run **Generate RPC User Credentials**. Give it a name such as `myiphone`. StartOS shows the password once: copy it. If Knots doesn't restart by itself, restart it.
2. Open **Interfaces**, then **RPC**. In the **Tor** section, copy the address. It looks like `https://abcd…xyz.onion`. If there isn't one, click **Add Onion Service** first.
3. In the app, tap **Connect your node**, choose **Mainnet**, and paste the whole address into **RPC address**. The app fills in port 443 and turns on **Use HTTPS** by itself.
4. Enter the user and password and tap **Connect**. Tor starts inside the app; the first connection can take a minute or two.

Copying the password from the Mac to the iPhone works with Universal Clipboard when both are signed in to the same Apple ID. Don't send it in a message or email.

### On other nodes

Add an `rpcauth` line to `bitcoin.conf` (the `rpcauth.py` script that comes with Bitcoin Core and Knots makes one) and publish the RPC port as a Tor onion service, for example with `HiddenServicePort 8332 127.0.0.1:8332` in `torrc`. In the app, enter the onion address, port 8332, and leave **Use HTTPS** off.

The node must be Bitcoin Knots following the BLAKE2b fork, with its wallet feature turned on. The app keeps watch-only copies of your wallets in a node wallet called `cormorant`, the same one desktop Shrike uses.

### Which chain your node follows

Bitcoin Knots 29.4.1 or later follows the BLAKE2b chain. The pre-RDTS Knots flavor and Bitcoin Core follow the SHA256 chain. On StartOS the Bitcoin service offers these as flavors, and a service that depends on Bitcoin can't choose one, so check which flavor you installed.

Crossbill doesn't refuse a node on the other chain. It connects, and shows **Not replay protected** with the reason, such as that the node's tip isn't a fork header. A send signed on the phone is then not protected either: its signature is valid on both chains. A wallet that signs on a Krux can't send at all. Crossbill stops with "Your Krux only signs replay-protected transactions", since that is all Paperclip's firmware signs.

## Step 6: Add a wallet

- **A wallet you already use in Shrike:** choose **Use my seed words**, pick the number of words, and type them in order. Add the passphrase if it has one. If desktop Shrike already uses this node, the app finds the wallet there and needs no scan. Otherwise pick the address type and a date before the wallet's first payment, and your node scans from there.
- **A new wallet:** choose **Create a new wallet**, write the 24 words on paper, and type back the three the app asks for.
- **A Krux hardware wallet:** choose **Use my Krux**. See [Hardware wallet](#hardware-wallet-optional) below.

Never take a screenshot of seed words. Screenshots go to Photos, and often to iCloud. If you do take one, the app reminds you to delete it.

### Two-factor (optional)

Right after the first wallet, the app offers two-factor: a 6-digit code from an authenticator app before every send and before showing seed words. Tap **Skip for now** to leave it for later (Settings, Security, Two-factor).

1. Tap **Set up two-factor**.
2. In your authenticator app (Google Authenticator, Microsoft Authenticator, 2FAS, Ente Auth or the iPhone's Passwords app), add an account by scanning the QR code. It's strongest on another device, such as a second phone or a tablet.
3. Type the 6-digit code it shows and tap **Turn on two-factor**.
4. Write the eight recovery codes on the paper with your seed words. Each works once in place of a code if you lose the authenticator.

### App PIN and duress PIN (optional)

In Settings, Security, App PIN, choose six digits that aren't your iPhone passcode. From then on, when Face ID doesn't work, Crossbill asks for this PIN instead of the passcode, to open the app and before signing. If a face is ever added to Face ID, Crossbill asks for the PIN until you confirm the change was yours in Settings, Security, App PIN.

A duress PIN is a second PIN for when someone forces you to open Crossbill: cancel Face ID and type it, and Crossbill opens showing only one wallet you choose. Use a wallet with a small amount in it, and keep the Crossbill skin, since skins hint at what you hold.

If you forget the app PIN, remove Crossbill from the iPhone and add your wallets again with your seed words.

### Backup (recommended)

In Settings, Security, Backup, choose a password and save the file somewhere other than this iPhone, such as iCloud Drive or a computer. Write the password with your seed words: it can't be reset. On a new iPhone, tap **Restore from a backup** on the welcome screen, then enter your node's password and each wallet's seed words, or scan its Krux. The file never holds seed words or passwords.

### Hardware wallet (optional)

Crossbill works with Paperclip's [K210 Krux Hardware Wallet](https://shop.paperclip-xbt.xyz/product/k210-krux-hardware-wallet/), running Paperclip's Krux firmware (standard Krux won't sign these transactions). The seed words stay on the Krux, and every send is signed there. Settings, Hardware wallet in the app has the same steps, what the Krux's warnings mean, and links.

1. **On the Krux,** choose **Load Mnemonic**, **Words** and type your seed words, or **New Mnemonic** to make new ones (write them on the backup card). On the screen that follows, use **Passphrase** if you have one, and **Customize** to set Network to **Mainnet** and Script Type to your wallet's address type (**Native Segwit - 84** is Crossbill's default). With new words, both are under **Wallet Options**. Then **Load Wallet** (or **Continue** with new words).
2. **A new wallet from the Krux:** in Crossbill, Add a wallet, **Use my Krux**. On the Krux, **Extended Public Key**, then **ZPUB - QR Code** (YPUB for Nested Segwit, XPUB for Taproot or Legacy), and scan it. Or save it to microSD there and open the `.pub` file in Crossbill.
3. **A wallet already on this iPhone:** Settings, Wallets, the wallet, **Sign with a Krux**. Type the same seed words on the Krux from your paper copy (with the passphrase, address type and account) and scan its key. Crossbill checks it's the same wallet, then asks whether to take the seed words off this iPhone, so only the Krux can sign (suggested), or keep them so either can. Taking them off needs the key scanned from the Krux's screen, not a file, so Crossbill knows the Krux holds them right then.
4. **To send:** write the payment as usual and choose **Sign on your Krux** on the review screen. On the Krux: **Sign**, **PSBT**, **Load from camera**, point it at Crossbill's codes, answer **Yes** to *Bitcoin only, Unified SIGHASH_ALL (0x21)*, check every address and amount, and choose **Sign to QR code**. Back in Crossbill, **Scan the Krux's signed codes**, then **Send**.
5. **With microSD instead of QR codes:** in Crossbill, **Save for microSD instead** and save the file to the card with a card reader (Files app). On the Krux: **Load from SD card**, then **Sign to SD card**. In Crossbill, **Open the signed file** (it ends in `-signed.psbt`).

The Krux can keep your seed words encrypted on itself (**Backup Mnemonic**, **Encrypted**), so you load them **From Storage** next time. That's a convenience, not a backup: keep the paper copy.

### Lightning (optional)

If you run [Lightning Fork](https://github.com/paulscode/lightning-fork) on StartOS, Crossbill can send and receive Lightning payments through it. Your node keeps the money and the keys; the iPhone gets a key to the node's dashboard, which you can remove there.

1. **For paying away from home,** give the dashboard an onion address first. In StartOS, either accept the **Add Onion Service** task Lightning Fork shows, or open Lightning Fork's **Dashboard** interface and add a Tor address there. Leave **SSL off**: Tor already encrypts the connection.
2. **On your computer,** open the Lightning Fork dashboard. In its menu, choose **Mobile app**, then **Pair a phone**, and enter the dashboard's password (Lightning Fork's **Dashboard Password** action shows it).
3. **In Crossbill,** open Settings, Node and Lightning, **Lightning**, and tap **Scan**. Point the iPhone at the code; it works once, for five minutes. The first time, iOS asks whether Crossbill may find devices on your local network: allow it, so Crossbill can reach the node at home.
4. The **Lightning** tab appears between Market and Mining.

At home, Crossbill talks to the node on your network, over HTTPS it checks against the certificate fingerprint in the code. Away from home, it uses the onion through its own Tor.

**Paying a shop's Lightning invoice** usually means paying an invoice on the SHA256 chain. Your node pays it through a bridge, set up in the dashboard under **Paying SHA256 invoices**: either your own bridge, which pays with BTC from a Lightning node on the SHA256 chain on your server ([docs/own-bridge.md](docs/own-bridge.md) walks through it), or a service someone runs for you, which you pay in XBT. Crossbill says which before you pay.

Changing the dashboard password, restoring Lightning Fork to another server, or a new root certificate on the server means pairing again. To remove the iPhone, use Settings, Node and Lightning, Lightning, **Unpair this iPhone**, or remove it under Mobile app in the dashboard.

### Mining (optional)

If you run the [KD Box Dashboard](https://github.com/crossbill-wallet/kdbox-dashboard) for Goldshell KD Box miners converted to BLAKE2b (on StartOS it's in the Crossbill registry, version 0.2.0 or later), the Mining tab shows your miners and can stop and resume them.

1. **On your computer,** open the dashboard's **Web UI** and sign in, then choose **Pair Crossbill** at the top. The code works once, for ten minutes.
2. **In Crossbill,** open the **Mining** tab, tap **Pair with your dashboard**, then **Scan**. The first time, reaching the dashboard through Tor can take a minute.

The code carries the dashboard's onion address, so the Mining tab works away from home too. To remove the iPhone, use Settings, Mining, **Unpair from this dashboard**, or **Remove** under Crossbill Wallet on the dashboard's page.

### Swap on DEX (optional)

If you run [BasicSwap on StartOS](https://github.com/connorslab/basicswap-startos) from Connor's Lab, Crossbill can trade through it: see the offers for XBT, bid, and move coins in and out of BasicSwap's wallets. BasicSwap keeps the coins and runs each swap.

1. **In StartOS,** open BasicSwap, then **Interfaces**, and copy the **Tor** address, the one ending in `.onion`. If there isn't one, add a Tor address to the interface first.
2. **Still in StartOS,** open BasicSwap's **Actions** and run **Show website password**.
3. **In Crossbill,** open the **Market** tab and tap **Swap on DEX**, then **Pair BasicSwap**. Paste or scan the address, type the password, and tap **Connect**. The first time, reaching BasicSwap through Tor can take a minute.

That password can do everything on your BasicSwap, including withdrawals, so treat the iPhone accordingly; [SECURITY.md](SECURITY.md) has the details. The iPhone needs a passcode for Crossbill to keep it.

**Buying XBT:** under **Buy**, choose the coin to pay with, enter how much you want, and tap **Smart Buy**. BasicSwap picks the cheapest offers, and Crossbill shows the plan to check before placing it. Or tap **Offer Order Book** and bid on one yourself. Your BasicSwap needs enough of the paying coin in its own wallet first: **Wallets** shows each coin's deposit address, and **New address** there makes a fresh one. While a deposit is unconfirmed, **Incoming** shows beside the connection's status.

**Selling with an offer of your own:** under **Offer**, choose the coin to send and the coin to get, enter how much and the rate (**Market rate** fills one in from your BasicSwap's prices), and tap **Continue**. The terms start on BasicSwap's own choices: filled once, up for an hour, bids accepted automatically. Choose **I accept each one** to have every bid wait for you instead; it then shows as **Waiting for you** under Activity. **Your offers** lists what you've posted, and **Revoke offer** takes one off the order book. Leave a little in the wallet for the network fee: BasicSwap turns away an offer for all of it.

**Getting coins out:** under **Wallets**, open a coin and tap **Withdraw**. For an XBT address of your own, leave Swap on DEX for the Wallet tab, copy a receive address, and come back: Crossbill keeps the withdrawal screen as you left it until the app locks.

If Crossbill says it doesn't know whether BasicSwap got a request, look at **Activity**, the wallet's balance and **Your offers** before doing anything else, then tap **I've checked**. To remove the pairing, use Settings, Swap on DEX, **Unpair from this BasicSwap**; to cut off a lost iPhone, run **Rotate website password** on BasicSwap in StartOS.

### Notifications (optional)

In Settings, Notifications, turn on **Notifications** and allow them when iOS asks. Crossbill then tells you when a payment you sent or received gets its first confirmation and its sixth, and when a Lightning payment goes through. Each has its own switch. Amounts stay out of the notifications unless you turn on **Show amounts**, since anyone holding your iPhone can read the Lock Screen.

iOS decides when Crossbill can check: at most about every 15 minutes, and less often when the battery is low or Crossbill is rarely opened. Swiping Crossbill away in the app switcher stops the checks until you open it again, so leave it in the switcher. **Background App Refresh** must be on for Crossbill, in the iPhone's Settings, General, Background App Refresh. To check while the iPhone is locked, Crossbill keeps the node's password and the Lightning key readable while it's locked; [SECURITY.md](SECURITY.md) says what that means.

### Widgets (optional)

Crossbill has two widgets, **XBT price** and **Balance**, for the Home Screen and the Lock Screen.

- **Home Screen:** touch and hold an empty spot, tap **Edit**, then **Add Widget**. Search for Crossbill, pick one, swipe to the size you want and tap **Add Widget**.
- **Lock Screen:** touch and hold the Lock Screen, tap **Customize**, then **Lock Screen**, tap the row of widgets under the clock and pick a Crossbill widget.

Widgets can't run Tor, so they show what Crossbill last got through it, with the time, and change when you open Crossbill. Settings, Appearance and widgets, Widgets chooses the wallet the Balance widget shows, or keeps the balance out of widgets. Anyone who sees your iPhone can read a widget, on the Lock Screen too. To have iOS hide the Lock Screen balance until Face ID recognizes you, turn off **Lock Screen Widgets** in the iPhone's Settings, Face ID & Passcode, under Allow Access When Locked.

## Step 7: Check it with a small amount

1. Compare the balance and the first receive address with Shrike on your computer.
2. Send a small amount to an address of your own, and check it arrives.
3. On the review screen, check it says **Replay protected**.

## Keeping it running

- **Free Apple ID:** the app stops opening 7 days after you install it. Connect the iPhone, open the project (`npm run ios:open` in this folder) and press Run. Don't delete the app first; installing over it keeps your wallets and settings.
- **Paid Apple Developer account:** choose your paid team instead of Personal Team in Signing & Capabilities and press Run. That install lasts a year.
- **Developer Mode** has to stay on for an app installed from Xcode. Turning it off doesn't delete anything, but the app won't open until it's back on.
- **After changing the code, or downloading a new version:** run `npm install`, then `npm run ios:sync`, then press Run. Installing over the app keeps your wallets, settings and two-factor.

## When something goes wrong

| What you see | What to do |
| --- | --- |
| Signing errors: "Your team has no devices", "No profiles for ..." | Connect the iPhone, choose it at the top of Xcode, wait for Xcode to prepare it, then click Try Again. |
| "Failed to register bundle identifier" or "isn't available" | The bundle ID is taken. Run `./setup.sh` again with a different one. |
| Developer Mode isn't in Settings | Press Run in Xcode once with the iPhone connected; then it appears. |
| "Untrusted Developer" on the iPhone | Settings, General, VPN & Device Management, your Apple ID, Trust. |
| The app opened before but won't now | The 7 days are up, or Developer Mode is off. See [Keeping it running](#keeping-it-running). |
| "A TLS error caused the secure connection to fail" | Check **Use HTTPS** matches the address: on for StartOS's `https://` onion address on port 443, off for a plain RPC port such as 8332. |
| "The node refused the RPC user name or password" | Make a new RPC user and enter it again. StartOS only shows a password once. |
| "Couldn't reach your node" after a while | Tap the red banner, then Try Again. Check the node is running and the phone has a connection. |
| "That code doesn't match" when turning on two-factor or sending | Set the iPhone's clock automatically (Settings, General, Date & Time), and the authenticator's device too. Codes change every 30 seconds; wait for a fresh one. |
| The Market tab says "Couldn't reach xbt.live through Tor" | The app tries new routes by itself and shows each step. If it keeps failing, tap **Get it once without Tor**, or turn off **Get the price through Tor** in Settings. |
| "Tor on this iPhone stopped responding" | Close Crossbill (swipe it away in the app switcher) and open it again. |
| Signing errors that name **ShrikeWidgets**, or an App Group | In Signing & Capabilities, choose your team for the ShrikeWidgets target too, then click Try Again. Or close Xcode, run `npm run ios:widgets` in this folder, and open it again. |
| "Failed to show Widget" or "Could not attach to pid" right after a successful build | Xcode ran the widgets on their own. At the top of the window, change **ShrikeWidgets** next to your iPhone's name to **App**, then press Run. The widgets install with the app. |
| Crossbill asks for the app PIN and the Face ID button is gone | Face ID's faces changed since you set the PIN. If that was you, open Settings, Security, App PIN, tap **It was me: use Face ID again** and enter the PIN. If it wasn't, someone with your passcode added a face: change your iPhone passcode and remove the face in the iPhone's Settings, Face ID & Passcode. |
| "That password doesn't open this backup" | Check the password, capitals included. If the file was edited or damaged, use another copy. |
| Review says an address "isn't" your contact or an address you paid | It looks like one you know but isn't the same: a common scam. Get the address again from its source and compare every character. |
| A widget says "Open Crossbill to show ..." | Open Crossbill once. If Settings, Appearance and widgets, Widgets says the App Group isn't set up, run `npm run ios:sync` and press Run again. |
| A widget shows an old price | Widgets can't fetch the price themselves. Open Crossbill; with a price widget on screen it fetches the price as it opens. |
| The Krux won't read Crossbill's codes | On the signing screen, set Code detail to **Low**. Turn the iPhone's brightness up and hold the Krux a hand's width or two away. |
| The Krux warns "Unverified input amounts!" | Expected when a send spends two or more Segwit coins. The unified signature covers every coin's amount, so choose Yes. |
| The Krux says "Path mismatch", or won't sign | The Krux is set to another address type or account, or holds other seed words or another passphrase. On the Krux, check Wallet, Customize and the passphrase. |
| "This Krux holds different seed words, or a different passphrase" | When linking, load exactly the wallet's seed words and passphrase on the Krux, then show its key again. |
| The Krux refuses the transaction straight away | It isn't running Paperclip's firmware. Standard Krux refuses unified signatures. |
| Lightning: "Can't reach your Lightning node" away from home | The dashboard needs an onion address with SSL off. See [Lightning](#lightning-optional). Settings, Node and Lightning, Lightning shows whether Crossbill knows one. |
| Lightning: "The node didn't accept that code" | Codes work once, for five minutes. Make a new one: Mobile app, Pair a phone. |
| Lightning: "Your node no longer accepts this iPhone" | The dashboard password changed, or the iPhone was removed under Mobile app. Pair again. |
| Lightning: "the node's certificate doesn't match" | Lightning Fork was restored to another server, or the server has a new root certificate. Pair again, and remove the old entry under Mobile app. |
| Lightning: pairing at home fails, and there's no onion yet | Allow Local Network for Crossbill in the iPhone's Settings, Privacy & Security, Local Network, then scan a new code. |
| Lightning: "SHA256 invoices can't be paid yet" | Set up a bridge in the dashboard, under Paying SHA256 invoices. |
| Lightning: "Set a passcode on this iPhone" | Lightning needs an iPhone passcode, as seed words do. |
| The wallet isn't found on the node | This version supports the standard account 0 paths only: m/84'/0'/0', m/86'/0'/0', m/49'/0'/0' and m/44'/0'/0'. Check the derivation in desktop Shrike (the wallet's Settings, Keystore). |

## Making it your own

[README.md](README.md) explains how the app is put together, which file does what and how to run the tests. `npm run dev` runs the screens in a browser against a local test node, which is quicker than installing on the phone for every change.

To give it a name of your own, change `appName` in `capacitor.config.ts` and `CFBundleDisplayName` in `ios/App/App/Info.plist` and `ios/App/ShrikeWidgets/Info.plist`, and replace the icons in `resources/`, `public/bird.png`, the launch image and the widgets' bird. If you publish anything, read [NOTICE](NOTICE) first: the code is Apache 2.0, but the Crossbill, Shrike and Sparrow names and logos aren't licensed for use as another product's brand.
