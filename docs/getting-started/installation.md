# Installation

## Installing

ditto needs [Bun](https://bun.sh) and Docker. Clone the repository and install the dependencies:

```sh
bun install
```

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
