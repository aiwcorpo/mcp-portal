import { TestBed } from '@angular/core/testing';
import { HttpResponse, http } from 'msw';
import { SessionService } from '../../core/session.service';
import { useMockApi } from '../../../testing/mock-api';
import { Recorded, field, fill, recordWrites, tick, toggle } from '../../../testing/forms';
import { button, configureTestApp, openRoute, text, until } from '../../../testing/test-app';

const SETTINGS = '/api/v1/admin/settings/security';

describe('SecurityPage', () => {
  const { server, store } = useMockApi();
  const writes: Recorded[] = [];

  beforeAll(() => recordWrites(server, (url) => url === SETTINGS, writes));
  beforeEach(() => {
    writes.length = 0;
    store.update({ admin: true });
  });

  async function open(url = '/admin/security') {
    const navigation = configureTestApp();
    await TestBed.inject(SessionService).load();
    const harness = await openRoute(url);
    await until(() => expect(document.getElementById('sec-window')).toBeTruthy());
    return { navigation, harness };
  }

  function narrowBounds(change: Partial<(typeof store.state)['security']['bounds']>): void {
    const { security } = store.state;
    store.update({ security: { ...security, bounds: { ...security.bounds, ...change } } });
  }

  it('shows the values and the bounds of the gateway', async () => {
    await open();

    expect((field('sec-window') as HTMLInputElement).value).toBe('300');
    expect(text()).toContain('Allowed now: 300 s (5 min) to 900 s (15 min).');
    expect((field('sec-floor') as HTMLSelectElement).value).toBe('destructive');
    expect(tick('choice').checked).toBe(true);
    expect(tick('mfaAll').checked).toBe(false);
    expect(tick('auto').checked).toBe(false);
  });

  it('takes the range of the window from the bounds, not from the page', async () => {
    narrowBounds({ adminMfaMaxAge: { min: 300, max: 600 } });
    await open();

    expect(text()).toContain('Allowed now: 300 s (5 min) to 600 s (10 min).');
    fill('sec-window', '700');
    await until(() => expect(text()).toContain('Enter a whole number of seconds from 300 to 600.'));
    expect(button('Save').getAttribute('aria-disabled')).toBe('true');
  });

  it('locks the window when the operator limit leaves one value, and says why', async () => {
    narrowBounds({ adminMfaMaxAge: { min: 300, max: 300 } });
    await open();

    expect((field('sec-window') as HTMLInputElement).disabled).toBe(true);
    expect(text()).toContain('Fixed by the operator limit: the fresh MFA window is 300 s (5 min).');
  });

  it('closes the levels below the minimum and the controls the operator closed', async () => {
    store.update({
      security: {
        ...store.state.security,
        bounds: {
          ...store.state.security.bounds,
          confirmationFloorMinimum: 'destructive',
          confirmationUserChoiceAllowed: false,
          autoAcceptDescriptionChangesAllowed: false,
        },
        settings: { ...store.state.security.settings, confirmationUserChoice: false },
      },
    });
    await open();

    const floor = field('sec-floor') as HTMLSelectElement;
    const none = Array.from(floor.options).find((option) => option.value === 'none');
    expect(none?.disabled).toBe(true);
    expect(text()).toContain('are closed by the operator limit or the minimum of the profile');
    expect(tick('choice').disabled).toBe(true);
    expect(tick('auto').disabled).toBe(true);
    expect(text()).toContain('Closed by the operator of this installation.');
  });

  it('warns next to the automatic acceptance that the model reads descriptions', async () => {
    await open();

    expect(text()).toContain('The model reads these descriptions.');
    expect(text()).toContain('Off by default.');
    expect(tick('auto').getAttribute('aria-describedby')).toContain('sec-auto-warning');
  });

  it('raises the default with the floor, so the default is never below it', async () => {
    store.update({
      security: {
        ...store.state.security,
        settings: {
          ...store.state.security.settings,
          confirmationFloor: 'none',
          confirmationDefault: 'none',
        },
        bounds: { ...store.state.security.bounds, confirmationFloorMinimum: 'none' },
      },
    });
    await open();

    fill('sec-floor', 'writes');

    await until(() => expect((field('sec-default') as HTMLSelectElement).value).toBe('writes'));
  });

  it('saves a tightening with the ETag it read and without any MFA', async () => {
    const { navigation } = await open();

    toggle('mfaAll');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    button('Save').click();

    await until(() => expect(text()).toContain('Saved the security settings.'));
    expect(writes).toHaveLength(1);
    expect(writes[0].headers).toEqual({ 'if-match': '"settings-1"' });
    expect(writes[0].body).toEqual({
      adminMfaMaxAge: 300,
      confirmationFloor: 'destructive',
      confirmationDefault: 'destructive',
      confirmationUserChoice: true,
      requireMfaForAllApprovals: true,
      autoAcceptDescriptionChanges: false,
    });
    expect(navigation.assign).not.toHaveBeenCalled();
    expect(store.state.security.settings.requireMfaForAllApprovals).toBe(true);
  });

  it('keeps the form across the login that a loosening needs, and saves it once more after', async () => {
    const { navigation, harness } = await open();

    fill('sec-window', '600');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    button('Save').click();
    await until(() =>
      expect(navigation.assign).toHaveBeenCalledWith(
        '/api/v1/auth/login?stepUp=true&returnPath=%2Fadmin%2Fsecurity%3Fmfa%3Dok',
      ),
    );
    expect(store.state.security.settings.adminMfaMaxAge).toBe(300);

    store.update({ mfaFresh: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin/security?mfa=ok');
    await until(() =>
      expect(text()).toContain('Identity confirmed. Check the form and save again.'),
    );
    expect((field('sec-window') as HTMLInputElement).value).toBe('600');
    expect(writes).toHaveLength(1);

    button('Save').click();
    await until(() => expect(text()).toContain('Saved the security settings.'));
    expect(store.state.security.settings.adminMfaMaxAge).toBe(600);
  });

  it('drops a form kept for a login that was abandoned when the page opens normally', async () => {
    const { navigation, harness } = await open();
    fill('sec-window', '600');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    button('Save').click();
    await until(() => expect(navigation.assign).toHaveBeenCalledTimes(1));

    store.update({ mfaFresh: true });
    await harness.navigateByUrl('/admin/overrides');
    await harness.navigateByUrl('/admin/security');
    await until(() => expect(document.getElementById('sec-window')).toBeTruthy());
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin/security?mfa=ok');

    await until(() => expect(text()).toContain('Identity confirmed. Repeat the change.'));
    expect((field('sec-window') as HTMLInputElement).value).toBe('300');
  });

  it('shows the settings as they are now and says so when someone else changed them (412)', async () => {
    await open();
    toggle('mfaAll');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    store.update({
      security: {
        ...store.state.security,
        settings: { ...store.state.security.settings, confirmationUserChoice: false },
        revision: 2,
      },
    });

    button('Save').click();

    await until(() => expect(text()).toContain('Someone changed this in the meantime'));
    await until(() => expect(tick('choice').checked).toBe(false));
    expect(tick('mfaAll').checked).toBe(false);
  });

  it('shows the field error of a 422 with the range that applies now and keeps the typed value', async () => {
    await open();
    fill('sec-window', '800');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    narrowBounds({ adminMfaMaxAge: { min: 300, max: 600 } });
    store.update({ mfaFresh: true });

    button('Save').click();

    await until(() => expect(text()).toContain('The gateway accepts 300 to 600 seconds now.'));
    expect((field('sec-window') as HTMLInputElement).value).toBe('800');
    expect(text()).toContain('Allowed now: 300 s (5 min) to 600 s (10 min).');
  });

  it('keeps the ETag it read after a 422, so a change made meanwhile is refused with 412', async () => {
    await open();
    fill('sec-window', '800');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    narrowBounds({ adminMfaMaxAge: { min: 300, max: 600 } });
    store.update({ mfaFresh: true });
    button('Save').click();
    await until(() => expect(text()).toContain('The gateway accepts 300 to 600 seconds now.'));

    store.update({
      security: {
        ...store.state.security,
        settings: { ...store.state.security.settings, requireMfaForAllApprovals: true },
        revision: 2,
      },
    });
    fill('sec-window', '500');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    button('Save').click();

    await until(() => expect(text()).toContain('Someone changed this in the meantime'));
    await until(() => expect(tick('mfaAll').checked).toBe(true));
    expect(writes.map((write) => write.headers)).toEqual([
      { 'if-match': '"settings-1"' },
      { 'if-match': '"settings-1"' },
    ]);
    expect(store.state.security.settings.adminMfaMaxAge).toBe(300);
  });

  it('names the minimum when the floor is below it (422)', async () => {
    server.use(
      http.put(SETTINGS, () =>
        HttpResponse.json(
          { error: 'confirmation_floor_below_minimum', minimum: 'writes' },
          { status: 422 },
        ),
      ),
    );
    await open();
    toggle('mfaAll');
    await until(() => expect(button('Save').getAttribute('aria-disabled')).not.toBe('true'));
    button('Save').click();

    await until(() =>
      expect(text()).toContain(
        'The lowest level cannot be below "A code for every operation that changes data" now.',
      ),
    );
  });

  it('says so when the freshness check is off on the installation', async () => {
    server.use(
      http.get(SETTINGS, () =>
        HttpResponse.json({
          ...store.state.security.settings,
          bounds: store.state.security.bounds,
          adminMfaOff: true,
        }),
      ),
    );
    await open();

    expect(text()).toContain('The freshness check of administrator logins is switched off');
  });
});
