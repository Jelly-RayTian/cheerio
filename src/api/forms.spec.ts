import { beforeEach, describe, expect, it } from 'vitest';
import { cheerio, forms } from '../__fixtures__/fixtures.js';
import type { CheerioAPI } from '../index.js';

describe('$(...)', () => {
  let $: CheerioAPI;

  beforeEach(() => {
    $ = cheerio.load(forms);
  });

  describe('.serializeArray', () => {
    it('() : should leave template contents out of form controls', () => {
      const html = `
        <form id="owner"><input name="live" value="1">
          <template><input name="draft" value="2"></template>
        </form>
      `;
      const live = [{ name: 'live', value: '1' }];
      $ = cheerio.load(html);

      expect($('#owner').serializeArray()).toStrictEqual(live);

      // In a fragment, the form's parent is not an element.
      $ = cheerio.load(html, null, false);

      expect($('#owner').serializeArray()).toStrictEqual(live);
    });

    it('() : should leave out controls that name another form', () => {
      $ = cheerio.load(`
        <input form="owner" name="before" value="1">
        <form id="owner">
          <input name="inside" value="2">
          <input form="second" name="reassigned" value="3">
          <input form="owner" name="named" value="4">
        </form>
        <textarea form="owner" name="after">5</textarea>
        <form id="second"></form>
      `);

      // Controls outside the form that name it are included, in tree order.
      expect($('#owner').serializeArray()).toStrictEqual([
        { name: 'before', value: '1' },
        { name: 'inside', value: '2' },
        { name: 'named', value: '4' },
        { name: 'after', value: '5' },
      ]);
      expect($('#second').serializeArray()).toStrictEqual([
        { name: 'reassigned', value: '3' },
      ]);
    });

    it('() : should resolve the form attribute to the first element with the ID', () => {
      $ = cheerio.load(`
        <div id="dup"></div>
        <form id="dup"><input name="inside" value="1"></form>
        <input form="dup" name="outside" value="2">
        <form id="twice"><input name="first" value="3"></form>
        <form id="twice"><input name="second" value="4"></form>
        <input form="twice" name="named" value="5">
      `);

      // The first `#dup` is not a form, so the outside control is disowned.
      expect($('form#dup').serializeArray()).toStrictEqual([
        { name: 'inside', value: '1' },
      ]);
      // The named control belongs to the first of the duplicate forms.
      expect($('form#twice').first().serializeArray()).toStrictEqual([
        { name: 'first', value: '3' },
        { name: 'named', value: '5' },
      ]);
      expect($('form#twice').last().serializeArray()).toStrictEqual([
        { name: 'second', value: '4' },
      ]);
    });

    it('() : should not fall back to ancestry for unmatched form attributes', () => {
      $ = cheerio.load(`
        <div id="not-a-form"></div>
        <form id="owner">
          <input form="" name="empty" value="1">
          <input form="missing" name="missing" value="2">
          <input form="not-a-form" name="nonform" value="3">
          <input form="OWNER" name="case" value="4">
          <input name="own" value="5">
        </form>
      `);

      expect($('#owner').serializeArray()).toStrictEqual([
        { name: 'own', value: '5' },
      ]);
    });

    it('() : should keep XML form serialization limited to descendants', () => {
      $ = cheerio.load(
        '<root><form id="owner"><input form="missing" name="inside" value="1"/></form><input form="owner" name="outside" value="2"/></root>',
        { xmlMode: true },
      );

      expect($('form').serializeArray()).toStrictEqual([
        { name: 'inside', value: '1' },
      ]);
    });

    it('() : should not let forms outside the HTML namespace own controls', () => {
      $ = cheerio.load('<form id="owner"><svg><form></form></svg></form>');
      $('svg form').append('<input name="inside" value="1">');
      const inside = [{ name: 'inside', value: '1' }];

      expect($('#owner').serializeArray()).toStrictEqual(inside);
      expect($('svg form').serializeArray()).toStrictEqual([]);
    });

    it('() : should serialize controls of a form inside template contents', () => {
      $ = cheerio.load(`
        <template>
          <form id="owner">
            <input name="inside" value="1">
            <input form="owner" name="named" value="2">
          </form>
          <input form="owner" name="sibling" value="3">
        </template>
        <input form="owner" name="outside" value="4">
      `);

      /*
       * Template contents are a separate, unconnected tree: descendants
       * belong to the form, but `form` attributes do not associate.
       */
      expect($('#owner').serializeArray()).toStrictEqual([
        { name: 'inside', value: '1' },
        { name: 'named', value: '2' },
      ]);

      // Htmlparser2 keeps template contents below the template element.
      $ = cheerio.load(
        '<template><form id="owner"><input name="inside" value="1"></form><input form="owner" name="sibling" value="2"></template>',
        { xml: { xmlMode: false } },
      );
      expect($('#owner').serializeArray()).toStrictEqual([
        { name: 'inside', value: '1' },
      ]);
    });

    it('() : should not skip SVG template children or serialize foreign controls', () => {
      $ = cheerio.load(
        '<form id="owner"><svg><template></template><input name="foreign" value="1"></svg><input name="inside" value="2"></form><svg><input form="owner" name="named-foreign" value="3"></svg>',
      );
      $('svg template').append('<input name="in-template" value="4">');

      /*
       * Only HTML templates hold inert contents, and only HTML elements
       * can be form controls.
       */
      expect($('#owner').serializeArray()).toStrictEqual([
        { name: 'in-template', value: '4' },
        { name: 'inside', value: '2' },
      ]);
    });

    it('() : should not associate detached controls via the form attribute', () => {
      $ = cheerio.load(`
        <div id="wrap">
          <form id="owner">
            <input name="inside" value="1">
            <input form="missing" name="fallback" value="2">
          </form>
          <input form="owner" name="outside" value="3">
        </div>
      `);
      const $wrap = $('#wrap');
      $wrap.remove();

      /*
       * Unconnected controls ignore the `form` attribute and fall back to
       * their ancestor form, per the HTML form owner rules.
       */
      expect($wrap.find('#owner').serializeArray()).toStrictEqual([
        { name: 'inside', value: '1' },
        { name: 'fallback', value: '2' },
      ]);

      // A loaded fragment is the document tree, so association applies.
      $ = cheerio.load(
        '<form id="owner"><input name="inside" value="1"></form><input form="owner" name="outside" value="2">',
        null,
        false,
      );
      expect($('#owner').serializeArray()).toStrictEqual([
        { name: 'inside', value: '1' },
        { name: 'outside', value: '2' },
      ]);
    });

    it('() : should serialize multiple forms in one call', () => {
      $ = cheerio.load(`
        <input form="second" name="before" value="1">
        <form id="first"><input name="a" value="2"></form>
        <input form="first" name="between" value="3">
        <form id="second"><input name="b" value="4"></form>
        <input form="second" name="after" value="5">
      `);

      expect($('form').serializeArray()).toStrictEqual([
        { name: 'a', value: '2' },
        { name: 'between', value: '3' },
        { name: 'before', value: '1' },
        { name: 'b', value: '4' },
        { name: 'after', value: '5' },
      ]);
    });

    it('() : should find the nearest form after moving controls', () => {
      $ = cheerio.load(
        '<form id="outer"></form><form id="inner"><input name="nested" value="1"><input form="outer" name="named" value="2"></form><form id="deep"><input name="deep" value="4"></form>',
      );
      $('#inner').prepend($('#deep'));
      $('#outer').append($('#inner'), '<input name="after" value="3">');

      expect($('#outer').serializeArray()).toStrictEqual([
        { name: 'named', value: '2' },
        { name: 'after', value: '3' },
      ]);
      expect($('#inner').serializeArray()).toStrictEqual([
        { name: 'nested', value: '1' },
      ]);
    });

    it('() : should get form controls', () => {
      expect($('form#simple').serializeArray()).toStrictEqual([
        {
          name: 'fruit',
          value: 'Apple',
        },
      ]);
    });

    it('() : should get nested form controls', () => {
      expect($('form#nested').serializeArray()).toHaveLength(2);
      const data = $('form#nested').serializeArray();
      data.sort((a, b) => a.value.localeCompare(b.value));
      expect(data).toStrictEqual([
        {
          name: 'fruit',
          value: 'Apple',
        },
        {
          name: 'vegetable',
          value: 'Carrot',
        },
      ]);
    });

    it('() : should not get disabled form controls', () => {
      expect($('form#disabled').serializeArray()).toStrictEqual([]);
    });

    it('() : should not get form controls with the wrong type', () => {
      expect($('form#submit').serializeArray()).toStrictEqual([
        {
          name: 'fruit',
          value: 'Apple',
        },
      ]);
    });

    it('() : should get selected options', () => {
      expect($('form#select').serializeArray()).toStrictEqual([
        {
          name: 'fruit',
          value: 'Orange',
        },
      ]);
    });

    it('() : should not get unnamed form controls', () => {
      expect($('form#unnamed').serializeArray()).toStrictEqual([
        {
          name: 'fruit',
          value: 'Apple',
        },
      ]);
    });

    it('() : should get multiple selected options', () => {
      expect($('form#multiple').serializeArray()).toHaveLength(2);
      const data = $('form#multiple').serializeArray();
      data.sort((a, b) => a.value.localeCompare(b.value));
      expect(data).toStrictEqual([
        {
          name: 'fruit',
          value: 'Apple',
        },
        {
          name: 'fruit',
          value: 'Orange',
        },
      ]);
    });

    it('() : should get individually selected elements', () => {
      const data = $('form#nested input').serializeArray();
      data.sort((a, b) => a.value.localeCompare(b.value));
      expect(data).toStrictEqual([
        {
          name: 'fruit',
          value: 'Apple',
        },
        {
          name: 'vegetable',
          value: 'Carrot',
        },
      ]);
    });

    it('() : should standardize line breaks', () => {
      expect($('form#textarea').serializeArray()).toStrictEqual([
        {
          name: 'fruits',
          value: 'Apple\r\nOrange',
        },
      ]);
    });

    it("() : shouldn't serialize the empty string", () => {
      expect($('<input value=pineapple>').serializeArray()).toStrictEqual([]);
      expect(
        $('<input name="" value=pineapple>').serializeArray(),
      ).toStrictEqual([]);
      expect(
        $('<input name="fruit" value=pineapple>').serializeArray(),
      ).toStrictEqual([
        {
          name: 'fruit',
          value: 'pineapple',
        },
      ]);
    });

    it('() : should serialize inputs without value attributes', () => {
      expect($('<input name="fruit">').serializeArray()).toStrictEqual([
        {
          name: 'fruit',
          value: '',
        },
      ]);
    });
  });

  describe('.serialize', () => {
    it('() : should get form controls', () => {
      expect($('form#simple').serialize()).toBe('fruit=Apple');
    });

    it('() : should get nested form controls', () => {
      expect($('form#nested').serialize()).toBe('fruit=Apple&vegetable=Carrot');
    });

    it('() : should not get disabled form controls', () => {
      expect($('form#disabled').serialize()).toBe('');
    });

    it('() : should get multiple selected options', () => {
      expect($('form#multiple').serialize()).toBe('fruit=Apple&fruit=Orange');
    });

    it("() : should encode spaces as +'s", () => {
      expect($('form#spaces').serialize()).toBe('fruit=Blood+orange');
    });
  });
});
