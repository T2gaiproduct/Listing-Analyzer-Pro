import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isDescriptionDuplicatingBullets,
  isDescriptionDuplicatingTitle,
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

describe("isDescriptionDuplicatingBullets", () => {
  it("detects description that is just bullets joined", () => {
    const bullets = [
      "INDIVIDUAL CUSHIONED SEATING FOR GENUINE COMFORT – Separate cushions.",
      "BUILT FOR PROFESSIONAL COMMERCIAL ENVIRONMENTS – Reception and clinics.",
      "CURVED TUBULAR ARMRESTS AND FLOOR-PROTECTION RUBBER PADS – Anti-slip pads.",
    ];
    assert.equal(isDescriptionDuplicatingBullets(bullets.join("\n\n"), bullets), true);
  });

  it("allows a real prose description that only overlaps a little", () => {
    const bullets = [
      "Chrome metal frame with padded tandem seating for lobbies.",
      "Easy-clean tan cushions designed for high-traffic waiting rooms.",
    ];
    const description =
      "Mahmayi HF benches are designed for airports and clinics. "
      + "Order matching units for larger waiting rooms.";
    assert.equal(isDescriptionDuplicatingBullets(description, bullets), false);
  });
});

describe("isDescriptionDuplicatingTitle", () => {
  it("rejects meta/title chrome used as description", () => {
    const title =
      "Mawa Pistachio Nuts Salted & Roasted 1kg | Crunchy Dry Fruits | No added oil or Preservatives | 100% Natural crunchy snacks | Rich source of Plant Protein| Resealable Zipper pouch | 1kg : Amazon.ae: Grocery";
    const description =
      "Mawa Pistachio Nuts Salted & Roasted 1kg | Crunchy Dry Fruits | No added oil or Preservatives | 100% Natural crunchy snacks | Rich source of Plant Protein| Resealable Zipper pouch | 1kg";
    assert.equal(isDescriptionDuplicatingTitle(description, title), true);
  });

  it("keeps real prose descriptions", () => {
    const title = "Mawa Pistachio Nuts Salted & Roasted 1kg";
    const description =
      "Salted and roasted pistachio nuts with no added oil or preservatives. "
      + "Packed in a resealable zipper pouch for lasting freshness.";
    assert.equal(isDescriptionDuplicatingTitle(description, title), false);
  });
});
