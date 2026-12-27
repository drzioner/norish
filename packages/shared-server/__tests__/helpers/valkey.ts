import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import type { ChildProcess } from "node:child_process";
import type { AddressInfo, Socket } from "node:net";
import { ValkeyContainer } from "@testcontainers/valkey";
import { GenericContainer, Wait } from "testcontainers";

/**
 * The Valkey image docker/compose.base.yaml ships. Every test that runs against
 * a real Valkey starts this one, read from the compose file so the two cannot
 * drift apart.
 */
export const VALKEY_IMAGE = composeValkeyImage();

function composeValkeyImage(): string {
  const compose = readFileSync(
    new URL("../../../../docker/compose.base.yaml", import.meta.url),
    "utf8"
  );
  const image = /^\s*image:\s*(valkey\/valkey:\S+)\s*$/m.exec(compose)?.[1];

  if (!image) throw new Error("docker/compose.base.yaml names no Valkey image");

  return image;
}

/**
 * Docker Desktop's VM is shared by every workspace's suites under turbo, so a
 * start can take longer than testcontainers' 60 s default.
 */
export const CONTAINER_START_TIMEOUT_MS = 180_000;

/**
 * Without Docker, set NORISH_TEST_VALKEY_BIN to a valkey-server binary. Each start
 * then runs its own process on a free loopback port, so files stay as isolated as
 * the containers they replace. Docker stays the default when the variable is unset.
 */
const LOCAL_VALKEY_BIN = process.env.NORISH_TEST_VALKEY_BIN;
const LOCAL_VALKEY_START_TIMEOUT_MS = 20_000;

/** What a started Valkey offers the tests, whether it is a container or a local process. */
export interface StartedValkey {
  getHost(): string;
  getPort(): number;
  getConnectionUrl(): string;
  stop(): Promise<unknown>;
}

export function startValkey(): Promise<StartedValkey> {
  if (LOCAL_VALKEY_BIN) return startLocalValkey(LOCAL_VALKEY_BIN);

  return new ValkeyContainer(VALKEY_IMAGE).withStartupTimeout(CONTAINER_START_TIMEOUT_MS).start();
}

async function startLocalValkey(binary: string): Promise<StartedValkey> {
  const port = await freeLoopbackPort();
  const child = spawn(
    binary,
    ["--port", String(port), "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"],
    { stdio: "ignore" }
  );
  const spawnFailed = new Promise<never>((_, reject) => child.once("error", reject));

  await Promise.race([waitUntilAccepting(port, LOCAL_VALKEY_START_TIMEOUT_MS), spawnFailed]);

  return {
    getHost: () => "127.0.0.1",
    getPort: () => port,
    getConnectionUrl: () => `redis://127.0.0.1:${port}`,
    stop: () => stopProcess(child),
  };
}

function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();

    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;

      probe.close(() => resolve(port));
    });
  });
}

async function waitUntilAccepting(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await acceptsConnections(port)) return;

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`valkey-server did not accept connections on 127.0.0.1:${port}`);
}

function acceptsConnections(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");

    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  const exited = once(child, "exit");

  child.kill("SIGTERM");
  await exited;
}

/** The Redis image 0.25 shipped, which an install may keep: code with Lua runs on both. */
export const REDIS_IMAGE = "redis:8.10.1";

/**
 * Starts a Valkey or Redis image with its own command, and resolves to its URL.
 * In local mode the image is not used: NORISH_TEST_VALKEY_BIN answers instead.
 */
export async function startServer(image: string) {
  if (LOCAL_VALKEY_BIN) {
    const local = await startLocalValkey(LOCAL_VALKEY_BIN);

    return {
      url: local.getConnectionUrl().replace(/^redis:/, "valkey:"),
      stop: () => local.stop(),
    };
  }

  const container = await new GenericContainer(image)
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage("Ready to accept connections"))
    .withStartupTimeout(CONTAINER_START_TIMEOUT_MS)
    .start();

  return {
    url: `valkey://${container.getHost()}:${container.getMappedPort(6379)}`,
    stop: () => container.stop(),
  };
}

/** The server's URL as VALKEY_URL takes it: testcontainers hands out redis://. */
export function valkeyUrl(container: StartedValkey): string {
  return container.getConnectionUrl().replace(/^redis:/, "valkey:");
}

/**
 * A TCP proxy to Valkey whose open connections can be frozen: they stay open
 * and forward nothing, as a connection does when Valkey restarts behind
 * Docker's port forwarding. Connections made after a freeze work normally.
 * Closing it is an outage (every connection drops, new ones are refused), and
 * listening again brings Valkey back on the same port.
 */
export function freezableProxy(target: { host: string; port: number }) {
  let port = 0;
  const open: [Socket, Socket][] = [];
  const all: Socket[] = [];
  const server = createServer((client) => {
    const upstream = connect(target.port, target.host);

    for (const socket of [client, upstream]) {
      socket.on("error", () => {});
      all.push(socket);
    }
    client.pipe(upstream);
    upstream.pipe(client);
    open.push([client, upstream]);
  });

  return {
    /** Listens on a free local port, then on that same one, and resolves to its Valkey URL. */
    listen: () =>
      new Promise<string>((resolve) => {
        server.listen(port, "127.0.0.1", () => {
          port = (server.address() as AddressInfo).port;
          resolve(`valkey://127.0.0.1:${port}`);
        });
      }),
    freeze() {
      for (const [client, upstream] of open.splice(0)) {
        client.unpipe(upstream);
        upstream.unpipe(client);
        client.pause();
        upstream.pause();
      }
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of all.splice(0)) socket.destroy();
        open.length = 0;
        server.close(() => resolve());
      }),
  };
}
