import * as cheerio from 'cheerio';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractJsonLd, findProductNodes, jsonLdListings, productNodeToRaw } from '../src/adapters/jsonld.js';
import { FIXTURES } from './helpers.js';

const wrap = (json: string) => cheerio.load(`<html><head><script type="application/ld+json">${json}</script></head></html>`);

describe('JSON-LD extraction', () => {
  it('reads a Product with ListPrice priceSpecification, condition and availability', () => {
    const html = readFileSync(join(FIXTURES, 'stores/newegg/product-sony-wh-1000xm5.html'), 'utf8');
    const [p] = jsonLdListings(cheerio.load(html));
    expect(p).toMatchObject({
      price: 299.99,
      originalPrice: 399.99,
      inStock: true,
      condition: 'new',
      sku: '26-R27-001',
      rating: 4.7,
      url: 'https://www.newegg.com/p/N82E16826R270001',
    });
  });

  it('walks @graph, ItemList and ProductGroup variants', () => {
    const $ = wrap(
      JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebPage', name: 'ignored' },
          {
            '@type': 'ItemList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, url: 'https://s.test/a', item: { '@type': 'Product', name: 'A', offers: { price: 10 } } },
              { '@type': 'ListItem', position: 2, item: { '@type': ['Product', 'Thing'], name: 'B', url: 'https://s.test/b', offers: { price: '20.50' } } },
            ],
          },
          {
            '@type': 'ProductGroup',
            name: 'Shirt',
            url: 'https://s.test/shirt',
            hasVariant: [
              { '@type': 'Product', sku: 'S-RED', offers: { price: 15 } },
              { '@type': 'Product', sku: 'S-BLU', offers: { price: 16 } },
            ],
          },
        ],
      }),
    );
    const raws = findProductNodes(extractJsonLd($)).map(productNodeToRaw);
    expect(raws.map((r) => [r?.title, r?.price, r?.url])).toEqual([
      ['A', 10, 'https://s.test/a'],
      ['B', 20.5, 'https://s.test/b'],
      ['Shirt', 15, 'https://s.test/shirt'],
      ['Shirt', 16, 'https://s.test/shirt'],
    ]);
  });

  it('picks the cheapest of multiple offers and handles AggregateOffer', () => {
    const $ = wrap(
      JSON.stringify([
        { '@type': 'Product', name: 'Multi', offers: [{ price: 30, availability: 'OutOfStock' }, { price: 25, availability: 'https://schema.org/InStock' }] },
        { '@type': 'Product', name: 'Agg', offers: { '@type': 'AggregateOffer', lowPrice: '99.00', highPrice: '149.00' } },
      ]),
    );
    const [multi, agg] = jsonLdListings($);
    expect(multi).toMatchObject({ price: 25, inStock: true });
    expect(agg).toMatchObject({ price: 99, originalPrice: null });
  });

  it('tolerates broken JSON (raw newlines, trailing commas) and skips garbage', () => {
    const $ = cheerio.load(`
      <script type="application/ld+json">{"@type":"Product","name":"Line
        Break","offers":{"price":"5.00",},}</script>
      <script type="application/ld+json">this is not json</script>`);
    expect(jsonLdListings($)).toEqual([expect.objectContaining({ title: 'Line Break', price: 5 })]);
  });
});
