import { describe, expect, it } from 'vitest';
import { mayReachOffice } from '../helpers/web';

const doc = encodeURIComponent('http://services:3100/wopi/files/1');

describe('What of the office server can be reached from outside', () => {
  it.each(['/browser/0e6f/cool.html?WOPISrc=x', '/browser/0e6f/images/a.svg', '/cool/ws?WOPISrc=x', '/cool/clipboard?WOPISrc=x&Tag=..', '/cool/media?a=1', `/cool/${doc}/download/abc`, `/cool/${doc}/insertfile`])('%s', (address) => {
    expect(mayReachOffice(address)).toBe(true);
  });
  it.each([
    '/', '/hosting/discovery', '/cool/convert-to/pdf', '/cool/convert-to/txt/../../ws', '/cool/ws/../convert-to', '/cool/ws/%2e%2E/convert-to', '/cool/./ws', '//cool/ws', '/cool/getMetrics', '/cool/adminws', '/cool/mcp', '/cool/render-search-result',
    '/browser/../cool/convert-to/pdf', '/browser/dist/admin/admin.html', '/browser/dist/%61dmin/admin.html', '/browser//dist/admin/admin.html', `/cool/${doc}/ws`, '/cool/http:/services/download/../../convert-to', '/cool/wsx', '/wopi/files/1', '/office-line'
  ])('not %s', (address) => {
    expect(mayReachOffice(address)).toBe(false);
  });
});
