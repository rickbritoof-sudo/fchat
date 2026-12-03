// Automation templates shown on Home and in Automations › Templates.

import type { Locale } from "@/lib/i18n/locale"

export type TemplateIcon = "comment" | "follow" | "dm" | "story" | "sequence" | "live"

export type Template = {
  id: string
  title: string
  description: string
  channel: "instagram" | "tiktok"
  icon: TemplateIcon
  /** Ready to use, or shown as Coming soon. */
  ready: boolean
  popular?: boolean
  href?: string
  /** What it does, in short steps, for the detail card. */
  steps: string[]
}

type Text = Pick<Template, "title" | "description" | "steps">
type Def = Omit<Template, keyof Text> & { text: Record<Locale, Text> }

const DEFS: Def[] = [
  {
    id: "comentario-dm",
    channel: "instagram",
    icon: "comment",
    ready: true,
    popular: true,
    href: "/automations/new?plantilla=comentario-dm",
    text: {
      es: {
        title: "Enlaces de DM automáticos desde los comentarios",
        description: "Alguien comenta una palabra en tu reel o post y le llega un DM con tu link al instante.",
        steps: ["Elige el post o reel y la palabra clave", "Escribe el DM con su botón", "Pon el link que va a recibir"],
      },
      en: {
        title: "Auto-DM links from comments",
        description: "Someone comments a keyword on your reel or post and instantly gets a DM with your link.",
        steps: ["Choose the post or reel and the keyword", "Write the DM with its button", "Add the link they will get"],
      },
      pt: {
        title: "Links de DM automáticos a partir dos comentários",
        description: "Alguém comenta uma palavra no seu reel ou post e recebe na hora uma DM com o seu link.",
        steps: ["Escolha o post ou reel e a palavra-chave", "Escreva a DM com o botão", "Coloque o link que a pessoa vai receber"],
      },
    },
  },
  {
    id: "seguidores",
    channel: "instagram",
    icon: "follow",
    ready: true,
    href: "/automations/new?plantilla=seguidores",
    text: {
      es: {
        title: "Consigue seguidores antes de dar el link",
        description: "Antes de mandar el link, pide que te sigan y revisa que lo hayan hecho. Sube seguidores con cada reel.",
        steps: ["Igual que la anterior", "Activa «Pedir que te sigan»", "El link llega solo a quien te sigue"],
      },
      en: {
        title: "Get followers before sending the link",
        description: "Before sending the link, ask people to follow you and check that they did. Grow your followers with every reel.",
        steps: ["Same as the previous one", "Turn on “Ask to follow”", "Only your followers get the link"],
      },
      pt: {
        title: "Ganhe seguidores antes de enviar o link",
        description: "Antes de enviar o link, peça que sigam você e confira se seguiram. Aumente seus seguidores a cada reel.",
        steps: ["Igual ao anterior", "Ative «Pedir que sigam você»", "O link chega só a quem segue você"],
      },
    },
  },
  {
    id: "palabra-dm",
    channel: "instagram",
    icon: "dm",
    ready: true,
    href: "/atendente#gatilhos",
    text: {
      es: {
        title: "Responde cuando te escriben una palabra por DM",
        description: "Si alguien te manda «PRECIO» o «INFO» por mensaje directo, la IA responde siguiendo tu instrucción y manda tu link.",
        steps: ["Elige las palabras", "Dile a la IA qué responder", "Suma un link (opcional)"],
      },
      en: {
        title: "Reply when someone DMs you a keyword",
        description: "If someone sends you “PRICE” or “INFO” by direct message, the AI answers following your instruction and sends your link.",
        steps: ["Choose the keywords", "Tell the AI what to answer", "Add a link (optional)"],
      },
      pt: {
        title: "Responda quando alguém escreve uma palavra por DM",
        description: "Se alguém enviar «PREÇO» ou «INFO» por mensagem direta, a IA responde seguindo a sua instrução e manda o seu link.",
        steps: ["Escolha as palavras", "Diga à IA o que responder", "Adicione um link (opcional)"],
      },
    },
  },
  {
    id: "historias",
    channel: "instagram",
    icon: "story",
    ready: true,
    href: "/atendente#gatilhos",
    text: {
      es: {
        title: "Responde a quien reacciona a tus historias",
        description: "Cuando alguien responde una historia o te menciona en la suya, la IA le contesta al instante con lo que combinaste.",
        steps: ["Enciende respuestas o menciones", "Dile a la IA qué responder", "Suma un link (opcional)"],
      },
      en: {
        title: "Reply to people who react to your stories",
        description: "When someone replies to a story or mentions you in theirs, the AI answers right away with what you set.",
        steps: ["Turn on replies or mentions", "Tell the AI what to answer", "Add a link (optional)"],
      },
      pt: {
        title: "Responda a quem reage aos seus stories",
        description: "Quando alguém responde a um story ou marca você no story dela, a IA responde na hora com o que você combinou.",
        steps: ["Ligue respostas ou marcações", "Diga à IA o que responder", "Adicione um link (opcional)"],
      },
    },
  },
  {
    id: "secuencias",
    channel: "instagram",
    icon: "sequence",
    ready: false,
    href: "/automations/secuencias",
    text: {
      es: {
        title: "Secuencias de mensajes",
        description: "Una serie de mensajes que salen sola en los días siguientes, para quien te escribió hace poco.",
        steps: ["Elige quién entra", "Arma los mensajes y la espera entre cada uno", "Actívala"],
      },
      en: {
        title: "Message sequences",
        description: "A series of messages that go out on their own over the next days, to people who wrote to you recently.",
        steps: ["Choose who enters", "Write the messages and the wait between each one", "Turn it on"],
      },
      pt: {
        title: "Sequências de mensagens",
        description: "Uma série de mensagens que saem sozinhas nos dias seguintes, para quem escreveu para você há pouco tempo.",
        steps: ["Escolha quem entra", "Monte as mensagens e a espera entre cada uma", "Ative"],
      },
    },
  },
  {
    id: "tiktok-comentarios",
    channel: "tiktok",
    icon: "comment",
    ready: false,
    text: {
      es: {
        title: "Comentarios de TikTok a mensaje",
        description: "La misma automatización de comentarios, pero en tus videos de TikTok.",
        steps: ["Conecta TikTok", "Elige el video y la palabra", "Escribe el mensaje"],
      },
      en: {
        title: "TikTok comments to message",
        description: "The same comment automation, but on your TikTok videos.",
        steps: ["Connect TikTok", "Choose the video and the keyword", "Write the message"],
      },
      pt: {
        title: "Comentários do TikTok para mensagem",
        description: "A mesma automação de comentários, mas nos seus vídeos do TikTok.",
        steps: ["Conecte o TikTok", "Escolha o vídeo e a palavra", "Escreva a mensagem"],
      },
    },
  },
]

/** The templates with their texts in one language. */
export function templates(locale: Locale): Template[] {
  return DEFS.map(({ text, ...d }) => ({ ...d, ...text[locale] }))
}
