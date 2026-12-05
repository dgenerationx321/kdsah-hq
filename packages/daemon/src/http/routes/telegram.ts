import type { FastifyInstance } from "fastify";
import { HqError, type TelegramPairingView, type TelegramStatus } from "@kdsah-hq/shared";
import type { TelegramService } from "../../notify/telegram.js";

/**
 * Telegram in Settings (§1.18, ADR 0063): its status, opening pairing (a one-time code the user sends to
 * their bot), and unpairing. The bot token itself is connected through `POST /api/accounts` and is
 * never returned.
 */
export const registerTelegramRoutes = (
  app: FastifyInstance,
  telegram: TelegramService | undefined,
): void => {
  const service = (): TelegramService => {
    if (telegram === undefined) {
      throw new HqError("NOT_FOUND", "Telegram is not available in this daemon");
    }
    return telegram;
  };

  app.get("/api/telegram", (): Promise<TelegramStatus> => service().status());

  app.post("/api/telegram/pairing", async (): Promise<TelegramPairingView> => {
    const pairing = await service().beginPairing();
    return {
      code: pairing.code,
      expiresAt: pairing.expiresAt,
      ...(pairing.botUsername === undefined ? {} : { botUsername: pairing.botUsername }),
    };
  });

  app.delete("/api/telegram/pairing", async (): Promise<TelegramStatus> => {
    service().unpair();
    return service().status();
  });
};
