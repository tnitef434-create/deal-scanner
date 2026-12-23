import * as cheerio from 'cheerio';
import { plain } from '../core/identify.ts';
import { namesOtherShop } from './names.ts';
import type { Lead } from '../core/types.ts';

/**
 * Coupon pages with a fixed address per shop, so they work without a search
 * engine. Only sites that let an honest scanner in are listed: many others
 * (RetailMeNot, Groupon, Honey, Wethrift...) refuse, and are left alone.
 * {d} is the domain (nordvpn.com), {n} the name in it (nordvpn).
 */
const PAGES = `goodshop.com/coupons/{d} promocodes.com/{n}-coupons lovecoupons.com/{n} askmeoffers.com/{n}-coupons/ grabon.in/{n}-coupons/ ozbargain.com.au/product/{n} ozbargain.com.au/deals/{d}
cheapies.nz/deals/{d} couponfollow.com/site/{d} hotukdeals.com/vouchers/{d} coupons.com/coupon-codes/{n} savings.com/coupons/{d} vouchercodes.co.uk/{d} savoo.co.uk/{n}-vouchers myvouchercodes.co.uk/{n}
picodi.com/us/{n} deal.town/{n} discountreactor.com/coupons/{d} kiplinger.com/coupons/{n} couponzguru.com/{n}-coupons/ acties.nl/{n} kortingscode.nl/{n} diski.nl/{n} gutscheine.de/{n} gutscheinsammler.de/gutscheine/{n}
sparwelt.de/gutscheine/{n} gutscheine.focus.de/gutscheine/{n} gutscheine.spiegel.de/{n} dealabs.com/codes-promo/{d} radins.com/code-promo/{n}/ cupones.es/{n} picodi.com/pl/{n}`.split(/\s+/);
const NO_WWW = /^(couponfollow|askmeoffers|gutscheine\.focus|gutscheine\.spiegel)\./;

export const couponPages = (domain: string) => PAGES.map((p) => `https://${NO_WWW.test(p) ? '' : 'www.'}${p.replace('{d}', domain).replace('{n}', domain.split('.')[0])}`);

const BUTTON = /^(?:(?:get|show|see|reveal|view|use|grab)(?: the| this| my| your| full| coupon| promo| discount| voucher)* code|pak deze code|(?:toon|bekijk|pak|gebruik) (?:de |deze )?(?:kortings|actie)?code|(?:voir|afficher|obtenir) le code|(?:gutschein|code|gutscheincode) (?:an)?zeigen|zum gutschein|(?:ver|mostrar|obtener) (?:el )?(?:código|cupón)|(?:pokaż|zobacz|odkryj) kod)\b/i;
const WORTH = /\d{1,3}\s?%|[€£$]\s?\d+|\d+\s?€|\b(?:free|gratis|kostenlos|offert)/i;

/** Offers whose code only shows after a click on that site. The code stays there, but the offer is worth a link. */
export function hiddenCodes(html: string, url: string, site: string, brand: string, ownPage: boolean): Lead[] {
  const $ = cheerio.load(html);
  $('script, style, noscript, template').remove();
  const words = (node: any) => $(node).find('*').addBack().contents().toArray().filter((n) => n.type === 'text').map((n: any) => n.data.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
  const out = new Map<string, Lead>();
  for (const button of $('a, button, span, div, p').toArray()) {
    const label = $(button).text().trim();
    if (label.length > 45 || !BUTTON.test(label)) continue;
    let card = $(button).parent(), text = '';
    for (let i = 0; i < 8 && card.length; i++, card = card.parent()) if (WORTH.test(text = words(card[0])) && text.length >= 40) break;
    if (text.length > 900 || !WORTH.test(text)) continue;
    const heading = card.find('h2, h3, h4').toArray().map(words).find((t) => WORTH.test(t) && t.length > 12);
    const title = (heading ?? text.replace(/\b(?:verified|used|last used|ends|expires)\b.*$/i, '')).replace(/^.{0,40}(?:show|get|see) (?:coupon |promo )?code\b\*?/i, '').replace(BUTTON, '').replace(/^(?:top )?coupon\b/i, '').replace(/\s*(?:see|show|get) (?:promo |coupon )?code.*$/i, '').trim().slice(0, 120);
    const named = [...title.matchAll(/(\p{Lu}[\p{L}\d.]{2,}) (?:gutschein|coupon|promo|voucher|kortingscode|discount code)/giu)].map((m) => plain(m[1])).filter((n) => /^\p{L}/u.test(n) && !/^(rabatt|korting|exclusive|discount|verified|deze|dit|this|the|with|your|and|met|new|code|online|extra)$/.test(n));
    if (/\b(?:usually|typical|rating)\b/i.test(title) || namesOtherShop(title, brand)) continue;
    const about = plain(title).includes(plain(brand));
    if (!about && (!ownPage || named.length)) continue;
    if (title.length > 12 && WORTH.test(title)) out.set(title.toLowerCase(), { title, url, site, snippet: '', code: true });
    if (out.size >= 4) break;
  }
  return [...out.values()];
}
