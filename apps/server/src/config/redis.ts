import { Redis } from "ioredis";

export class RedisConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedisConfigurationError";
  }
}

export interface RedisConfig {
  url: string;
}

export function getRedisConfig(): RedisConfig {
  const url = process.env.REDIS_URL?.trim();
  if (!url) {
    throw new RedisConfigurationError(
      "REDIS_URL is not set. Strict Redis mode requires REDIS_URL in your environment or .env file."
    );
  }
  return { url };
}

let sharedCommandClient: Redis | null = null;
let sharedPublisherClient: Redis | null = null;
let testPublisherOverride: ((channel: string, message: string) => Promise<void>) | null = null;

export function setRedisPublisherForTest(
  fn: ((channel: string, message: string) => Promise<void>) | null
): void {
  testPublisherOverride = fn;
}

function createClient(name: string): Redis {
  const { url } = getRedisConfig();
  const client = new Redis(url, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false
  });
  client.on("error", (err) => {
    console.error(`[Redis:${name}] Connection error:`, err.message);
  });
  return client;
}

export function getRedisClient(): Redis {
  if (!sharedCommandClient) {
    sharedCommandClient = createClient("cmd");
  }
  return sharedCommandClient;
}

export function getRedisPublisher(): Redis {
  if (!sharedPublisherClient) {
    sharedPublisherClient = createClient("pub");
  }
  return sharedPublisherClient;
}

export function createBullMQConnection(): Redis {
  return createClient("bullmq");
}

export function createRedisSubscriber(): Redis {
  return createClient("sub");
}

export async function publishToRedisChannel(channel: string, message: string): Promise<void> {
  if (testPublisherOverride) {
    await testPublisherOverride(channel, message);
    return;
  }
  await getRedisPublisher().publish(channel, message);
}

export async function closeRedisConnections(): Promise<void> {
  const clients = [sharedCommandClient, sharedPublisherClient].filter(Boolean) as Redis[];
  sharedCommandClient = null;
  sharedPublisherClient = null;
  await Promise.all(
    clients.map((c) => c.quit().catch(() => c.disconnect()))
  );
}
