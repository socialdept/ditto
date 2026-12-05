# Installation

## Installing

ditto needs [Bun](https://bun.sh) and Docker, and `ditto ci` also needs `openssl`, which macOS and most Linux systems include. Clone a release of the repository and install the dependencies:

```sh
git clone --branch v0.2.13 https://github.com/socialdept/ditto.git
cd ditto
bun install
```

`main` has the newest work and can change at any time. The [releases](https://github.com/socialdept/ditto/releases) list each version, and the [changelog](../../CHANGELOG.md) says what changed and what an upgrade needs.

Check it with the scenario list:

```sh
bun src/cli.ts list
```

## Running the first check

`ditto ci` needs nothing else. It starts its own network, runs every scenario and removes the network again:

```sh
bun src/cli.ts ci cocoon
```

See [A throwaway network](../running/ci.md) for testing your own PDS image, and [PDSes you already run](../running/targets.md) for servers that are already up.
