export function manual({ config, name, link, links }) {
  const { stage, release } = links
  const { quorum } = config.multisig
  const out = `../${name}-release`
  const signatures = Array(quorum).fill('<signature>').join(' ')
  return `
  Release ${name} with Pear alone, in this folder. Already uploaded? Start at 4.
  Works on any computer with this folder. Signers need only Pear and their key.

  1. Raise the version in package.json, then build
     npm run make
     pear build --package=package.json --config=pear.json --target=${out} --darwin-arm64-app=<path>
     (one --<system>-app for each system, see pear build --help)

  2. Upload it. It prints <staged>, a line that starts with pear://0.
     pear stage ${stage} ${out}

  3. Copy <live>, the verlink this prints (pear://0.0.<key> if it is empty). Then join them.
     pear info ${link}
     pear provision <staged> ${release} <live>

  4. Keep both online, here and on 2 other computers
     pear seed ${release}
     pear seed ${link}

  5. Copy <verlink>, the line that starts with pear://0. Then ask for signatures.
     pear info ${release}
     pear multisig request <verlink>

  6. ${quorum} signers run this and send back what it prints
     pear multisig sign <request>

  7. Refresh the live link, check, then publish. Do not stop the last one.
     pear info ${link}
     pear multisig verify <verlink> <request> ${signatures}
     pear multisig commit <verlink> <request> ${signatures}

  Lost a computer? Its key is ~/.pear/default and ~/.pear/default.public. Copy both from your
  backup to the same place on another one.
`
}
