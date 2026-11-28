// Reads the latest messages to an address from a mail catcher, for flows that email a code. Mailpit and MailHog are
// read through their own APIs. An Atmosfera sandbox's mail service is the third kind, used with --atmos.

export type MailKind = 'mailpit' | 'mailhog' | 'atmosfera'
export const MAIL_KINDS: MailKind[] = ['mailpit', 'mailhog', 'atmosfera']

export type Message = { id: string; subject: string; text: string }

async function json(url: string): Promise<any> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`The mail catcher answered ${res.status} for ${url}.`)
  return res.json()
}

const readers: Record<MailKind, (url: string, to: string) => Promise<Message[]>> = {
  // https://mailpit.axllent.org/docs/api-v1/
  async mailpit(url, to) {
    const list = await json(`${url}/api/v1/search?${new URLSearchParams({ query: `to:"${to}"`, limit: '10' })}`)
    return Promise.all(
      (list.messages ?? []).map(async (m: any) => {
        const full = await json(`${url}/api/v1/message/${m.ID}`)
        return { id: m.ID, subject: m.Subject ?? '', text: full.Text || full.HTML || '' }
      }),
    )
  },
  // https://github.com/mailhog/MailHog/blob/master/docs/APIv2.md
  async mailhog(url, to) {
    const list = await json(`${url}/api/v2/search?${new URLSearchParams({ kind: 'to', query: to, limit: '10' })}`)
    return (list.items ?? []).map((m: any) => ({ id: m.ID, subject: m.Content?.Headers?.Subject?.[0] ?? '', text: m.Content?.Body ?? '' }))
  },
  async atmosfera(url, to) {
    return (await json(`${url}/mail/messages?to=${encodeURIComponent(to)}`)).messages ?? []
  },
}

/** The latest messages to an address, newest first as the catcher orders them. */
export function messages(kind: MailKind, url: string, to: string): Promise<Message[]> {
  return readers[kind](url.replace(/\/+$/, ''), to)
}
