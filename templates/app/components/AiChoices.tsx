"use client";

import { aiAccounts, alternatives, type Balance } from "@bitbaum/ai-kit/market";
import { AiMarket } from "@bitbaum/chatkit/react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { card } from "@/components/ui";

/**
 * What AI this person has here, what it costs them, and what else there is.
 *
 * The companies, prices and their order (by cost, nothing else) are
 * `@bitbaum/ai-kit/market`'s and the screen is chatkit's, so every product
 * says the same. "hosted": a website may use a person's key, never the plan
 * they have with a company; so no plan is offered here.
 */
export function AiChoices({ vendor, onAddKey }: { vendor: string | null; onAddKey: () => void }) {
  const t = useTranslations("AiChoices");
  const format = useFormatter();
  const [balance, setBalance] = useState<Balance | null>(null);

  useEffect(() => {
    setBalance(null);
    if (!vendor) return;
    void fetch("/api/settings/model/balance")
      .then((r) => (r.ok ? (r.json() as Promise<{ balance: Balance | null }>) : null))
      .then((body) => setBalance(body?.balance ?? null))
      .catch(() => setBalance(null));
  }, [vendor]);

  const accounts = aiAccounts({
    keys: vendor ? [vendor] : [],
    balances: vendor && balance ? { [vendor]: balance } : {},
  });
  // The package's notes are English: this product says them in its own words, or not at all.
  const offers = alternatives(accounts, "hosted").map(({ note: _, ...offer }) => ({
    ...offer,
    ...(t.has(`notes.${offer.id}`) ? { note: t(`notes.${offer.id}`) } : {}),
  }));
  const dollars = (usd: number, digits: number) =>
    format.number(usd, { style: "currency", currency: "USD", maximumSignificantDigits: digits });

  return (
    <section className={card}>
      <AiMarket
        accounts={accounts}
        offers={offers}
        onAddKey={onAddKey}
        labels={{
          yours: t("yours"),
          none: t("none"),
          others: t("others"),
          othersNote: t("othersNote"),
          free: t("free"),
          perMonth: (price) => t("perMonth", { price }),
          asUsed: t("asUsed"),
          readOn: (day) => t("readOn", { day }),
          withKey: t("withKey"),
          left: (money) => t("left", { money }),
          spent: (money) => t("spent", { money }),
          freeLeft: (n) => t("freeLeft", { n }),
          noAnswer: t("noAnswer"),
          notTold: t("notTold"),
          question: (from, to) =>
            from === to ? t("questionOne", { from }) : t("question", { from, to }),
          small: (usd) => dollars(usd, 1),
          pages: {
            plan: t("pages.plan"),
            limits: t("pages.limits"),
            balance: t("pages.balance"),
            costs: t("pages.costs"),
          },
          addKey: t("addKey"),
          look: t("look"),
        }}
      />
    </section>
  );
}
