/**
 * Picture cards as Messenger shows them to the customer: the picture, the
 * title (a colour's code and name, or a product), the subtitle, then the
 * button. In the inbox and in "try the bot".
 */
export type PictureCard = { title: string; subtitle: string | null; imagePath: string | null };

export default function PictureCards({ cards, button }: { cards: PictureCard[]; button: string }) {
  return (
    <ul className="flex max-w-full gap-2 overflow-x-auto pb-1">
      {cards.map((card, position) => (
        <li key={position} className="w-40 shrink-0 overflow-hidden rounded-lg border border-border bg-surface text-foreground">
          {card.imagePath ? (
            // eslint-disable-next-line @next/next/no-img-element -- a product picture served by this app
            <img src={card.imagePath} alt={card.title} loading="lazy" className="block aspect-square w-full object-cover" />
          ) : (
            <div aria-hidden="true" className="aspect-square w-full bg-surface-hover" />
          )}
          <p dir="auto" className="truncate px-2 pt-1.5 text-xs font-semibold">
            {card.title}
          </p>
          {card.subtitle && (
            <p dir="auto" className="truncate px-2 text-[11px] text-muted">
              {card.subtitle}
            </p>
          )}
          <p dir="auto" className="mx-2 my-1.5 rounded bg-surface-hover py-1 text-center text-[11px] font-medium">
            {button}
          </p>
        </li>
      ))}
    </ul>
  );
}
