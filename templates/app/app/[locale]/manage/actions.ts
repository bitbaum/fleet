"use server";

/**
 * The back office's form actions. Each reads who is asking again: an action
 * is an address anybody can post to, whatever page showed the form.
 */
import { accessForms } from "@bitbaum/adminkit";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { toLocale } from "@/i18n/routing";
import { access, caller, signedIn } from "@/lib/manage/access";
import { localPath, ROUTES } from "@/lib/routes";

const people = (locale: string) => `${localPath(ROUTES.manage, toLocale(locale))}/people`;

export async function invite(locale: string, form: FormData) {
  const token = await accessForms(access, await caller()).invite(form);
  // Shown once, on the next screen; only its hash is stored.
  if (token) redirect(`${people(locale)}?invite=${encodeURIComponent(token)}`);
}

export async function revoke(locale: string, form: FormData) {
  await accessForms(access, await caller()).revoke(form);
  revalidatePath(people(locale));
}

export async function remove(locale: string, form: FormData) {
  await accessForms(access, await caller()).remove(form);
  revalidatePath(people(locale));
}

/** Accept an invitation for the account that is signed in now. */
export async function accept(locale: string, token: string) {
  const language = toLocale(locale);
  const here = `${ROUTES.manageJoin}?t=${encodeURIComponent(token)}`;
  const me = await signedIn();
  if (!me) redirect(`${localPath(ROUTES.signIn, language)}?next=${encodeURIComponent(here)}`);
  const joined = await access.accept(token, me.id);
  redirect(joined ? `${localPath(ROUTES.manage, language)}?welcome=1` : localPath(here, language));
}
