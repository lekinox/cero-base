# @cero-base/cli

Release a Pear app with several signers. The app's people meet in a private room, where `cero`
shares each release and collects the signatures. Pear does the signing and publishing.

## Install

You need Node.js 22+ and Pear 3.8.1 or newer.

```sh
curl https://install.pears.com/pear.sh | sh
npm install -g @cero-base/cli
```

A new Pear can take a minute to update itself to that version.

To run it once without installing, use `npx @cero-base/cli`. Never use `npx cero`: that npm name
belongs to someone else.

## Set up once

1. Run `cero` in your app's folder. Type your name and choose a password for your signing key, once
   for each computer. Then choose "Set up" your app.
2. Back up `~/.pear/default` and `~/.pear/default.public`. Without them nobody can replace your key.
3. Choose "Invite someone", then press `c` to copy the invite. Nothing is copied before you press `c`.
4. Each person runs it, or opens `cero` and chooses "Join a project". Esc skips the password for those
   who only keep the app online.
5. Choose "Release". The first time it asks who signs: check each person's code with them, and say how
   many must sign. One is fine to start. Then it goes on with the release.
6. Commit `pear.json` and `package.json`. The setup wrote the app's link in them.

Two other computers must stay on with `cero` open. Pear needs them to hold a copy of each release,
and they need no key. `cero` keeps every app you joined online. A service without a terminal works
too: run `cero join <code>` there once for each app, then `cero`.

Every signer's computer must reach two others. If a strict network stops that, open `cero` on one more
computer.

After that, run `cero` in any folder. It lists your projects and shows which one needs you. Open one
to see its status, folder and members. The folders are kept in `~/.cero/folders.json`. Your name and
password and devices are in the same list. Signing is tested on macOS and Linux.

## Your other devices

Choose "Devices", then "Add a device", and run the command it shows on the other one. Say yes when both
show the same code. The other device is then you: the same name, projects and signing key. You count as
one signer, whichever you sign on, and either can release from the project's folder.

- The key travels straight between your two devices, still locked with your password and sealed for the
  new one only. A device that already has projects cannot be added, and one that has another key keeps it.
- After a release or a change of signers from one device, run `git pull` on the other. Until then its
  old folder can sign and publish, but not start a release.
- A new password is only for the device you change it on.
- **Lost one?** Remove it in "Devices" on another. It still holds your key, locked with your password, so
  replace that key too: move the two `~/.pear/default` files away, choose "Become a signer", then
  "Change who signs". The others must be enough to sign that release.

## Each release

1. Run `cero` in the app's folder and choose "Release". It raises the version, builds and uploads. For
   another version, change `package.json` first.
2. Type your password when it asks. The other signers open the app in
   `cero`, choose "Sign" and type theirs.
3. When enough people have signed, anyone who signed chooses "Publish". Sign first to be able to
   publish. It cannot be undone, so it asks first.

## Change who signs

New people join with an invite and choose "Become a signer". Then choose "Change who signs", and how
many must. The next release is still signed by the people before, and moves every app that installs it
to a new link. After that, the new people sign.

To take someone out of the project, choose "Remove someone". A signer must stop signing first. After
that they see nothing new, and the invites from before stop working.

The old link stays online for those who update late. To cancel, choose the same people
again before you publish. An app that carries its link elsewhere, such as a phone build, needs the
new one too: it is `upgrade` in `package.json`.

## What your project needs

- A `make` script. `npm run make` leaves `<productName>.app`, `.AppImage` or `.msix` under `out/`,
  in a folder with `arm64` or `x64` in its name. Without a `productName`, `name` is used.
- The app reads its update link from `upgrade` in `package.json`.
- A `name` in `package.json` that none of your other apps has.
- Every platform the live release has. Copy the ones built elsewhere into `out/` after you raise
  the version.

## If something goes wrong

- **Your computer is gone.** Go on from another of your devices. If you have none, on a new one bring back the two key files and the app's folder, then run
  `cero` there and say yes. It releases on the same link. Everyone joins again with a new invite.
- **A key is lost.** Choose "Change who signs" and uncheck that person, while enough of the others can still sign.
- **`cero` does not work.** Run `cero manual` in the app's folder. It prints the steps to release with
  Pear alone, and does not use Cero.
- **It stopped halfway.** Open it again. It goes on from where it was.

## Security

- Private keys stay in `~/.pear`, in the format Pear uses, and leave it only for a device you add. `cero` asks for the
  password to sign, and never saves or sends it. The room carries public keys, signing
  requests and signatures, with the app's name, people's names, versions and release links.
- The link itself fixes who signs and how many must. Taking over on another computer, or being in the
  room, does not let anyone publish without those signatures.
- Names can be faked. Compare the code beside each name with its person before you choose who signs.
- Before you sign, `cero` checks the version, and refuses a release that would move the app to a link
  the room does not show.
- Send invites in private. Whoever has one can join the room and ask to be a signer.
- Keep the backups of your key private, and never keep enough keys to publish on one computer.
- A forgotten password is a lost key. If too few keys are left to sign, that link can never be
  updated again.

## Updates

A global install updates itself in the background while `cero` is open in a terminal. The new
version opens next time. Update a service with `npm install -g @cero-base/cli`.

## License

Apache-2.0
