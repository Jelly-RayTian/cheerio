import {
  type AnyNode,
  type Element,
  isDocument,
  isTag,
  type ParentNode,
} from 'domhandler';
import type { Cheerio } from '../cheerio.js';
import { htmlUri } from '../constants.js';

/*
 * https://github.com/jquery/jquery/blob/2.1.3/src/manipulation/var/rcheckableType.js
 * https://github.com/jquery/jquery/blob/2.1.3/src/serialize.js
 */
const submittableTags = new Set(['input', 'select', 'textarea', 'keygen']);
const submittableSelector = [...submittableTags].join(',');
const r20 = /%20/g;
const rCRLF = /\r?\n/g;

/**
 * Check whether an element is in the HTML namespace. Elements without a
 * namespace (htmlparser2) count as HTML.
 *
 * @private
 * @param elem - The element.
 * @returns Whether the element is an HTML element.
 */
function isHtml(elem: Element): boolean {
  return (elem.namespace ?? htmlUri) === htmlUri;
}

/**
 * Check whether an element is an HTML `template`, whose contents live in a
 * separate, inert tree. Templates in foreign namespaces (e.g. SVG) are
 * ordinary elements.
 *
 * @private
 * @param elem - The element.
 * @returns Whether the element is an HTML template.
 */
function isHtmlTemplate(elem: Element): boolean {
  return elem.name === 'template' && isHtml(elem);
}

/**
 * Find the root of the tree a form belongs to, without escaping template
 * contents: with parse5 they sit under a document node below the template,
 * with htmlparser2 directly below the template element.
 *
 * @private
 * @param form - The form.
 * @returns The tree root.
 */
function getTreeRoot(form: Element): AnyNode {
  let root: ParentNode = form;
  while (root.parent) {
    if (isDocument(root) && isTag(root.parent) && isHtmlTemplate(root.parent)) {
      // Parse5: root is the template contents document.
      break;
    }
    if (isTag(root.parent) && isHtmlTemplate(root.parent)) {
      // Htmlparser2: the template element itself roots its contents.
      root = root.parent;
      break;
    }
    root = root.parent;
  }
  return root;
}

/**
 * Scan a tree once and group its HTML form controls by form owner,
 * following the HTML form owner rules: a connected control with a `form`
 * attribute belongs to the first element in tree order with that ID, if it
 * is an HTML form, and to no form otherwise (there is no fallback to the
 * ancestor form); any other control belongs to its nearest HTML form
 * ancestor. Template contents are a separate tree and are not scanned, so
 * controls in them only associate when the scan starts inside them.
 *
 * @private
 * @param root - The tree to scan.
 * @param forms - The forms to collect controls for.
 * @param connected - Whether the tree is the loaded document or fragment.
 *   Detached trees and template contents are unconnected, so their controls
 *   ignore the `form` attribute.
 * @returns Controls grouped by form, in tree order.
 */
function scanFormControls(
  root: AnyNode,
  forms: Set<Element>,
  connected: boolean,
): Map<Element, Element[]> {
  const controlsByForm = new Map<Element, Element[]>(
    [...forms].map((form) => [form, []]),
  );
  const firstById = new Map<string, Element>();
  const candidates: { node: Element; ancestorForm: Element | null }[] = [];
  const stack: { node: AnyNode; ancestorForm: Element | null }[] = [
    { node: root, ancestorForm: null },
  ];

  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    const { node, ancestorForm } = entry;
    let childAncestorForm = ancestorForm;

    if (isTag(node)) {
      /*
       * A template element as scan root stands in for its contents, so it
       * is not itself part of the tree being scanned.
       */
      const isContentsRoot = node === root && isHtmlTemplate(node);
      if (!isContentsRoot) {
        const { id } = node.attribs;
        if (id && !firstById.has(id)) {
          firstById.set(id, node);
        }
        if (node.name === 'form' && isHtml(node)) {
          childAncestorForm = node;
        } else if (submittableTags.has(node.name) && isHtml(node)) {
          candidates.push({ node, ancestorForm });
        }
        // Template contents are in a separate tree and own no controls here.
        if (isHtmlTemplate(node)) {
          continue;
        }
      }
    }

    if ('children' in node) {
      const { children } = node;
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        /*
         * Elements and the root only, which also skips parse5's template
         * Document and text nodes.
         */
        if (isTag(child) || 'children' in child) {
          stack.push({ node: child, ancestorForm: childAncestorForm });
        }
      }
    }
  }

  for (const { node, ancestorForm } of candidates) {
    const ownerId = node.attribs['form'];
    let owner: Element | null;
    if (ownerId === undefined || !connected) {
      owner = ancestorForm;
    } else {
      const named = ownerId ? firstById.get(ownerId) : undefined;
      owner = named && named.name === 'form' && isHtml(named) ? named : null;
    }
    if (owner) {
      controlsByForm.get(owner)?.push(node);
    }
  }

  return controlsByForm;
}

/**
 * Get the controls each form owns, sharing one scan per tree between all
 * forms in it, so serializing many forms stays linear in the tree size.
 *
 * @private
 * @param forms - The forms.
 * @returns Controls grouped by form, in tree order.
 */
function getFormControls(forms: Element[]): Map<Element, Element[]> {
  const formsByRoot = new Map<AnyNode, Element[]>();
  for (const form of forms) {
    const root = getTreeRoot(form);
    const group = formsByRoot.get(root);
    if (group) {
      group.push(form);
    } else {
      formsByRoot.set(root, [form]);
    }
  }

  const controlsByForm = new Map<Element, Element[]>();
  for (const [root, group] of formsByRoot) {
    /*
     * Only the loaded document or fragment counts as connected; detached
     * trees and template contents do not.
     */
    const connected = isDocument(root) && !root.parent;
    const [only] = group;
    /*
     * A single form without an ID cannot be named by outside controls, so
     * scanning its subtree is enough.
     */
    const scanRoot =
      group.length === 1 && only && !only.attribs['id'] ? only : root;
    const scanned = scanFormControls(scanRoot, new Set(group), connected);
    for (const [form, controls] of scanned) {
      controlsByForm.set(form, controls);
    }
  }
  return controlsByForm;
}

/**
 * Encode a set of form elements as a string for submission.
 *
 * @category Forms
 * @example
 *
 * ```js
 * $('<form><input name="foo" value="bar" /></form>').serialize();
 * //=> 'foo=bar'
 * ```
 *
 * @returns The serialized form.
 * @see {@link https://api.jquery.com/serialize/}
 */
export function serialize<T extends AnyNode>(this: Cheerio<T>): string {
  // Convert form elements into name/value objects
  const arr = this.serializeArray();

  // Serialize each element into a key/value string
  const retArr = arr.map(
    (data) =>
      `${encodeURIComponent(data.name)}=${encodeURIComponent(data.value)}`,
  );

  // Return the resulting serialization
  return retArr.join('&').replace(r20, '+');
}

/**
 * Encode a set of form elements as an array of names and values.
 * When a form is selected, the controls it owns are serialized: its
 * descendants, except those that name another form with the `form`
 * attribute, plus controls outside it that name it with that attribute.
 *
 * @category Forms
 * @example
 *
 * ```js
 * $('<form><input name="foo" value="bar" /></form>').serializeArray();
 * //=> [ { name: 'foo', value: 'bar' } ]
 * ```
 *
 * @returns The serialized form.
 * @see {@link https://api.jquery.com/serializeArray/}
 */
export function serializeArray<T extends AnyNode>(
  this: Cheerio<T>,
): {
  name: string;
  value: string;
}[] {
  /*
   * Resolve the controls of all selected HTML forms up front, sharing one
   * scan per tree between them.
   */
  const htmlForms = this.toArray().filter(
    (elem): elem is T & Element =>
      isTag(elem) && elem.name === 'form' && isHtml(elem),
  );
  const controlsByForm =
    !this.options.xmlMode && htmlForms.length > 0
      ? getFormControls(htmlForms)
      : undefined;

  // Resolve all form elements from either forms or collections of form elements
  return this.map((_, elem) => {
    if (isTag(elem) && elem.name === 'form') {
      // XML has no form owners: a form's controls are its descendants.
      if (this.options.xmlMode) {
        return this._make(elem).find(submittableSelector).toArray();
      }
      return controlsByForm?.get(elem) ?? [];
    }
    return this._make(elem).filter(submittableSelector).toArray();
  })
    .filter(
      // Verify elements have a name (`attr.name`) and are not disabled (`:enabled`)
      '[name!=""]:enabled' +
        // And cannot be clicked (`[type=submit]`) or are used in `x-www-form-urlencoded` (`[type=file]`)
        ':not(:submit, :button, :image, :reset, :file)' +
        // And are either checked/don't have a checkable state
        ':matches([checked], :not(:checkbox, :radio))',
      // Convert each of the elements to its value(s)
    )
    .map<
      AnyNode,
      {
        name: string;
        value: string;
      }
    >((_, elem) => {
      const $elem = this._make(elem);
      const name = $elem.attr('name');
      if (!name) return [];
      // If there is no value set (e.g. `undefined`, `null`), then default value to empty
      const value = $elem.val() ?? '';

      // If we have an array of values (e.g. `<select multiple>`), return an array of key/value pairs
      if (Array.isArray(value)) {
        return value.map((val) =>
          /*
           * We trim replace any line endings (e.g. `\r` or `\r\n` with `\r\n`) to guarantee consistency across platforms
           * These can occur inside of `<textarea>'s`
           */
          ({ name, value: val.replace(rCRLF, '\r\n') }),
        );
      }
      // Otherwise (e.g. `<input type="text">`, return only one key/value pair
      return { name, value: value.replace(rCRLF, '\r\n') };
    })
    .toArray();
}
