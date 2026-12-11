import { TestBed } from '@angular/core/testing';
import { HttpResponse, http } from 'msw';
import { SessionService } from '../../core/session.service';
import { useMockApi } from '../../../testing/mock-api';
import { Recorded, field, fill, recordWrites } from '../../../testing/forms';
import { button, configureTestApp, openRoute, text, until } from '../../../testing/test-app';

const LEVEL = '/api/v1/me/confirmation-level';

describe('SettingsPage', () => {
  const { server, store } = useMockApi();
  const writes: Recorded[] = [];

  beforeAll(() => recordWrites(server, (url) => url === LEVEL, writes));
  beforeEach(() => {
    writes.length = 0;
  });

  function configure(change: Partial<(typeof store.state)['security']['settings']>): void {
    const { security } = store.state;
    store.update({ security: { ...security, settings: { ...security.settings, ...change } } });
  }

  async function open(url = '/settings') {
    const navigation = configureTestApp();
    await TestBed.inject(SessionService).load();
    const harness = await openRoute(url);
    await until(() => expect(text()).toContain('Your level now'));
    return { navigation, harness };
  }

  function options(): string[] {
    return Array.from((field('level') as HTMLSelectElement).options).map((option) => option.value);
  }

  it('offers the default and the levels from the floor up when users may choose', async () => {
    await open();

    expect(options()).toEqual(['default', 'destructive', 'writes']);
    expect(text()).toContain('Lowest level of this installation');
  });

  it('does not offer a level below the floor', async () => {
    configure({ confirmationFloor: 'writes', confirmationDefault: 'writes' });
    await open();

    expect(options()).toEqual(['default', 'writes']);
  });

  it('saves a raise without a second factor and shows the level that applies', async () => {
    const { navigation } = await open();

    fill('level', 'writes');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    button('Save').click();

    await until(() => expect(text()).toContain('Saved your level.'));
    expect(writes.map((write) => write.body)).toEqual([{ level: 'writes' }]);
    expect(navigation.assign).not.toHaveBeenCalled();
    expect(store.state.security.userLevel).toBe('writes');
  });

  it('keeps the choice across the login that lowering needs', async () => {
    store.update({ security: { ...store.state.security, userLevel: 'writes' } });
    const { navigation, harness } = await open();

    fill('level', 'destructive');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    button('Save').click();
    await until(() =>
      expect(navigation.assign).toHaveBeenCalledWith(
        '/api/v1/auth/login?stepUp=true&returnPath=%2Fsettings%3Fmfa%3Dok',
      ),
    );

    store.update({ mfaFresh: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/settings?mfa=ok');
    await until(() =>
      expect(text()).toContain('Identity confirmed. Check the level and save again.'),
    );
    expect((field('level') as HTMLSelectElement).value).toBe('destructive');

    button('Save').click();
    await until(() => expect(text()).toContain('Saved your level.'));
    expect(store.state.security.userLevel).toBe('destructive');
  });

  it('shows the level read only when users may not choose, and says a raised choice stays', async () => {
    configure({ confirmationUserChoice: false });
    store.update({ security: { ...store.state.security, userLevel: 'writes' } });
    await open();

    expect(document.getElementById('level')).toBeNull();
    expect(text()).toContain('On this installation the level is set by an administrator.');
    expect(text()).toContain('A level you chose earlier stays: A code for every operation');
  });

  it('does not mention a kept choice when there is none above the default', async () => {
    configure({ confirmationUserChoice: false });
    await open();

    expect(text()).not.toContain('A level you chose earlier stays');
  });

  it('reloads and explains when the installation stopped letting users choose (409)', async () => {
    await open();
    fill('level', 'writes');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    configure({ confirmationUserChoice: false });

    button('Save').click();

    await until(() =>
      expect(text()).toContain('Choosing a level is no longer possible on this installation.'),
    );
    expect(document.getElementById('level')).toBeNull();
  });

  it('says the installation is unavailable when the gateway is down', async () => {
    server.use(
      http.get(LEVEL, () => HttpResponse.json({ error: 'upstream_unavailable' }, { status: 503 })),
    );
    configureTestApp();
    await TestBed.inject(SessionService).load();
    await openRoute('/settings');

    await until(() => expect(text()).toContain('The service is temporarily unavailable.'));
  });
});
