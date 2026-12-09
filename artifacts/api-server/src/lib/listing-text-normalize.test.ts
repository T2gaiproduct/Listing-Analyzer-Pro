import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isJunkAmazonBullet,
  normalizeAmazonBulletPoints,
} from "./listing-text-normalize.js";

describe("isJunkAmazonBullet — Amazon warranty / protection chrome", () => {
  const junk = [
    "Go to Orders, select a refund method/pickup date, and keep the item in its original packaging.",
    "DELIVERY & CLAIM: Plan will be digitally fulfilled, no physical kit will be sent. Check Buyer/Seller messages. Helpline +971 4 581 3613.",
    "VALIDITY: Accidental Damage Plan valid for 12 or 24 months. Applicable to New devices or appliances.",
    "WHAT'S COVERED: Protection against drops, spills and cracked screens. Repair, replacement of same model, or reimbursement via Amazon gift coupon.",
    "FULFILLMENT: Unlimited number of claims up to purchase value. International coverage.",
    "Price in UAE - Amazon.ae free returns within 30 days",
    "Extended warranty protection plan for your device",
  ];

  const good = [
    "Ergonomic tandem seating with padded cushions for waiting areas and lobbies.",
    "Chrome metal frame with tan leather-style upholstery for high-traffic use.",
    "Easy to clean surfaces and sturdy armrests support all-day comfort.",
    "Dimensions designed for airport, hospital, and reception seating rows.",
  ];

  it("rejects warranty / returns / protection-plan bullets", () => {
    for (const line of junk) {
      assert.equal(isJunkAmazonBullet(line), true, line);
    }
  });

  it("keeps real product feature bullets", () => {
    for (const line of good) {
      assert.equal(isJunkAmazonBullet(line), false, line);
    }
  });

  it("normalizeAmazonBulletPoints drops junk and keeps features", () => {
    const out = normalizeAmazonBulletPoints([...junk, ...good]);
    assert.equal(out.length, good.length);
    assert.deepEqual(out, good);
  });
});
