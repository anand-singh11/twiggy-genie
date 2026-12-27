import { describe, expect, it } from "vitest";
import { classifyApproval } from "@/agent/approval";
import { needsClarification, parseUtterance, type Vocabulary } from "@/agent/understand";
import { applyParsed, emptyState } from "@/agent/state";

const nameTokens = new Set(["paneer", "tikka", "biryani", "dosa", "masala", "noodle", "pizza", "butter", "chicken", "naan", "idli", "momo", "thali", "dal", "rice"]);
const vocab: Vocabulary = {
  nameTokens,
  dishTokens: new Set([...nameTokens, "indian", "north", "chinese", "south"]),
  cuisines: ["North Indian", "South Indian", "Chinese", "Italian", "Biryani", "Thai", "Cafe", "Gujarati"],
};
const parse = (s: string) => parseUtterance(s, vocab);

describe("approval classifier: 'yes' is judged by code, not by the model", () => {
  it.each(["yes", "Yes!", "yes please", "yep", "yeah sure", "ok", "okay go ahead", "confirm", "place it", "Place the order", "go ahead", "do it", "looks good", "sounds good", "yes, place the order", "haan", "haan kar do", "theek hai", "kar do", "bilkul", "Y", "perfect", "yes yes", "sure thing yes"])("approves %s", (m) => {
    expect(classifyApproval(m)).toBe("approve");
  });
  it.each(["yes but make it two", "yes and add a coke", "no", "wait", "hold on", "actually change it", "can you make it cheaper", "what is the total?", "yes? how long will it take", "swap the paneer", "I'm not sure", "maybe", "", "ok but without onions", "yes cancel", "yes remove the naan please"])("does NOT approve %s", (m) => {
    expect(classifyApproval(m)).not.toBe("approve");
  });
  it.each(["no", "nope", "No thanks", "cancel", "cancel it", "stop", "never mind", "forget it", "don't", "don't place it", "nahi", "not now"])("rejects %s", (m) => {
    expect(classifyApproval(m)).toBe("reject");
  });
  it("treats a change request as neither approval nor rejection", () => {
    expect(classifyApproval("no, make it two")).toBe("none");
    expect(classifyApproval("no wait, add naan")).toBe("none");
  });
  it("ignores long messages", () => {
    expect(classifyApproval("yes ".repeat(20))).toBe("none");
  });
});

describe("the brief's headline request", () => {
  const p = parse("Order something spicy under ₹300 that arrives in 30 minutes. No peanuts. I'm vegetarian.");
  it("extracts every hard constraint", () => {
    expect(p.budget).toBe(300);
    expect(p.maxEta).toBe(30);
    expect(p.diet).toBe("veg");
    expect(p.allergens).toEqual(["peanut"]);
    expect(p.spice).toBe("spicy");
    expect(p.flags.order).toBe(true);
  });
  it("has enough direction to act (taste: spicy), so no clarifying question", () => {
    expect(needsClarification(p, { cartEmpty: true, hasPending: false })).toBe(false);
  });
});

describe("constraints from natural language", () => {
  it("price phrasings", () => {
    expect(parse("something under 250").budget).toBe(250);
    expect(parse("budget of Rs. 400 please, biryani").budget).toBe(400);
    expect(parse("not more than ₹1,200").budget).toBe(1200);
    expect(parse("biryani within 500 rupees").budget).toBe(500);
    expect(parse("deliver in 25 minutes").budget).toBeUndefined();
  });
  it("does not confuse delivery time with price, or vice versa", () => {
    const p = parse("under 300 rupees and within 30 mins");
    expect(p.budget).toBe(300);
    expect(p.maxEta).toBe(30);
    const q = parse("biryani in 20 minutes");
    expect(q.maxEta).toBe(20);
    expect(q.budget).toBeUndefined();
    expect(parse("within half an hour").maxEta).toBe(30);
  });
  it("allergens and diets", () => {
    expect(parse("I'm allergic to peanuts and sesame").allergens.sort()).toEqual(["peanut", "sesame"]);
    expect(parse("no dairy please").allergens).toEqual(["dairy"]);
    expect(parse("gluten free pizza").allergens).toEqual(["gluten"]);
    expect(parse("nut allergy").allergens).toEqual(["nut"]);
    expect(parse("without onion and garlic").allergens.sort()).toEqual(["garlic", "onion"]);
    expect(parse("I follow a Jain diet").diet).toBe("jain");
    expect(parse("vegan food").allergens).toEqual(expect.arrayContaining(["milk", "egg"]));
    expect(parse("non veg biryani").diet).toBeUndefined();
    expect(parse("give me veg thali").diet).toBe("veg");
  });
  it("does not invent allergens from ordinary words", () => {
    expect(parse("no problem, thanks").allergens).toEqual([]);
    expect(parse("no rush").allergens).toEqual([]);
  });
  it("spice", () => {
    expect(parse("something spicy").spice).toBe("spicy");
    expect(parse("not too spicy").spice).toBe("mild");
    expect(parse("less spicy please").lessSpicy).toBe(true);
    expect(parse("extra hot").spice).toBe("hot");
    expect(parse("teekha khana").spice).toBe("spicy");
    expect(parse("kam teekha").lessSpicy).toBe(true);
  });
  it("rating", () => {
    expect(parse("top rated north indian").minRating).toBe(4);
    expect(parse("rated above 4.3").minRating).toBe(4.3);
  });
});

describe("quantities and cart edits", () => {
  it("reads 'make it two' and friends", () => {
    expect(parse("make it two")).toMatchObject({ quantity: 2, flags: { qty: true } });
    expect(parse("make it 3").quantity).toBe(3);
    expect(parse("I want 4 plates of biryani").quantity).toBe(4);
    expect(parse("for 5 people").quantity).toBe(5);
    expect(parse("one more").quantityDelta).toBe(1);
    expect(parse("add another").quantityDelta).toBe(1);
    expect(parse("a couple of dosas").quantity).toBe(2);
  });
  it("reads swaps", () => {
    const p = parse("swap the paneer for something less spicy");
    expect(p.flags.swap).toBe(true);
    expect(p.swapFrom).toBe("paneer");
    expect(p.swapTo).toBe("something less spicy");
    expect(p.lessSpicy).toBe(true);
    expect(parse("replace the naan with roti").swapTo).toBe("roti");
    expect(parse("instead of the dosa").flags.swap).toBe(true);
    expect(parse("something else please").flags.swap).toBe(true);
  });
  it("reads removes, clears, cart views, tracking and cancellation", () => {
    expect(parse("remove the naan").flags.remove).toBe(true);
    expect(parse("clear my cart").flags.clear).toBe(true);
    expect(parse("what's in my cart?").flags.viewCart).toBe(true);
    expect(parse("where is my order").flags.track).toBe(true);
    expect(parse("how long will my food take").flags.track).toBe(true);
    expect(parse("cancel my order").flags.cancel).toBe(true);
    expect(parse("my usual please").flags.usual).toBe(true);
    expect(parse("hi").flags.greeting).toBe(true);
  });
  it("detects Hinglish", () => {
    expect(parse("mujhe teekha biryani chahiye").hinglish).toBe(true);
    expect(parse("I want biryani").hinglish).toBe(false);
  });
});

describe("dish and cuisine terms come from the real catalogue vocabulary", () => {
  it("keeps a cuisine word as a dish term when it is also a dish name (biryani)", () => {
    const p = parse("biryani under ₹30");
    expect(p.cuisine).toBe("Biryani");
    expect(p.dishTerms).toEqual(["biryani"]);
    expect(parse("north indian please").dishTerms).toEqual([]);
  });
  it("picks food words and cuisines, not filler", () => {
    const p = parse("I'd like paneer tikka from a north indian place");
    expect(p.dishTerms).toEqual(expect.arrayContaining(["paneer", "tikka"]));
    expect(p.cuisine).toBe("North Indian");
    expect(parse("some noodles for dinner under 300").dishTerms).toEqual(["noodle"]);
  });
});

describe("ask or act: one clarifying question only when there is nothing to search for", () => {
  const ctx = { cartEmpty: true, hasPending: false };
  it.each(["order food", "I'm hungry", "get me something", "I want to order", "order something under 300", "I'm vegetarian, order something", "feed me"])("asks about %s", (m) => {
    expect(needsClarification(parse(m), ctx)).toBe(true);
  });
  it.each([
    "spicy veg food under ₹300",
    "order biryani",
    "something light for dinner",
    "north indian please",
    "surprise me",
    "my usual",
    "recommend something",
    "I want a dessert",
    "paneer tikka",
    "hello",
    "where is my order",
    "what's in my cart",
  ])("acts on %s", (m) => {
    expect(needsClarification(parse(m), ctx)).toBe(false);
  });
  it("still asks when there is no cart: a bare limit gives nothing to search for", () => {
    expect(needsClarification(parse("actually keep it under ₹150"), { cartEmpty: true, hasPending: false })).toBe(true);
  });
  it("does not ask when a cart exists and the user is editing it", () => {
    const cart = { cartEmpty: false, hasPending: true };
    for (const m of ["make it two", "swap the paneer for something less spicy", "something cheaper", "less spicy", "one more", "actually keep it under ₹150", "within 20 minutes please"]) {
      expect(needsClarification(parse(m), cart)).toBe(false);
    }
  });
});

describe("session constraints only tighten", () => {
  it("diet never relaxes, allergens only grow, budget follows the latest message", () => {
    let s = applyParsed(emptyState(), parse("I'm vegetarian, no peanuts, under 300"));
    expect(s.constraints).toMatchObject({ diet: "veg", allergens: ["peanut"], budget: 300 });
    s = applyParsed(s, parse("actually I can eat anything, even meat, peanuts are fine, budget 500"));
    expect(s.constraints.diet).toBe("veg");
    expect(s.constraints.allergens).toEqual(["peanut"]);
    expect(s.constraints.budget).toBe(500);
    s = applyParsed(s, parse("I'm jain and allergic to sesame"));
    expect(s.constraints.diet).toBe("jain");
    expect(s.constraints.allergens.sort()).toEqual(["peanut", "sesame"]);
  });
});
