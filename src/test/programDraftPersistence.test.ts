import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { createProgramApplicationWriter } from '../entities/application/programSchoolReview';
import { setApiActorContext } from '../shared/api/httpClient';

const application = { id: 'draft-1', status: 'draft', updatedAt: '2026-12-05T01:00:00Z', notes: 'Đã lưu trước đó' };
const edited = { ...application, updatedAt: '2026-12-05T01:01:00Z', notes: 'Nội dung mới' };
const actor = { userId: 'student-qa', role: 'STUDENT' as const };
const ack = (data = edited) => Response.json({ success: true, data });
const unavailable = () => Response.json({ success: false, message: 'Unavailable' }, { status: 503 });
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

describe('program draft persistence', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: {
      sessionStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    } });
    setApiActorContext(actor);
  });

  afterEach(() => {
    setApiActorContext(null);
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    mock.restoreAll();
  });

  for (const track of ['collective', 'white-bird'] as const) {
    it(`keeps a failed ${track} draft on reload and confirms it only after retry succeeds`, async () => {
      let answer = unavailable;
      const fetch = mock.method(globalThis, 'fetch', async () => answer());
      const save = createProgramApplicationWriter<typeof application>(track);
      const observed: Array<string | undefined> = [];
      const unsubscribe = save.subscribeToSaveStatus(() => observed.push(save.getSaveStatus(edited.id)));

      await assert.rejects(save(edited), /Unavailable/);
      assert.deepEqual(observed, ['saving', 'failed']);
      unsubscribe();

      const reloaded = createProgramApplicationWriter<typeof application>(track);
      assert.equal(reloaded.getSaveStatus(edited.id), 'failed');
      assert.deepEqual(reloaded.mergeLocalDrafts([application], [application]), [edited]);
      assert.deepEqual(reloaded.mergeLocalDrafts([], []), [edited]);

      answer = ack;
      const pending = reloaded(edited);
      assert.equal(reloaded.getSaveStatus(edited.id), 'saving');
      await pending;
      assert.equal(reloaded.getSaveStatus(edited.id), 'saved');
      assert.deepEqual(reloaded.mergeLocalDrafts([edited], [edited]), [edited]);
      assert.equal(createProgramApplicationWriter(track).getSaveStatus(edited.id), undefined);
      const [url, { body }] = fetch.mock.calls[1].arguments as unknown as [string, { body: string }];
      assert.equal(url, `/api/v2/portal/${track}/applications/${edited.id}`);
      assert.deepEqual(JSON.parse(body).application, edited);
    });
  }

  it('does not report an earlier confirmation as saving a newer edit', async () => {
    let finishFirst!: (response: Response) => void;
    const firstResponse = new Promise<Response>((resolve) => { finishFirst = resolve; });
    let count = 0;
    mock.method(globalThis, 'fetch', () => ++count === 1 ? firstResponse : Promise.resolve(unavailable()));
    const save = createProgramApplicationWriter<typeof application>('collective');
    const observed: Array<string | undefined> = [];
    save.subscribeToSaveStatus(() => observed.push(save.getSaveStatus(edited.id)));
    const first = save(application);
    const second = save(edited);
    finishFirst(ack(application));
    await first;
    assert.equal(save.getSaveStatus(edited.id), 'saving');
    await assert.rejects(second, /Unavailable/);
    assert.ok(!observed.includes('saved'));
    assert.deepEqual(save.mergeLocalDrafts([application], [edited]), [edited]);
  });

  it('prefers the current saved draft over a response older than the latest acknowledgement', async () => {
    mock.method(globalThis, 'fetch', async () => ack({ ...edited, updatedAt: '2026-12-05T01:02:00Z' }));
    const save = createProgramApplicationWriter<typeof application>('white-bird');
    await save(edited);
    assert.deepEqual(save.mergeLocalDrafts([application], [edited]), [edited]);
    const newer = { ...edited, updatedAt: '2026-12-05T01:03:00Z', notes: 'Đã cập nhật từ phiên khác' };
    assert.deepEqual(save.mergeLocalDrafts([newer], [edited]), [newer]);
  });

  it('preserves a new dossier when a list request started before the draft was saved', async () => {
    mock.method(globalThis, 'fetch', async () => ack());
    const save = createProgramApplicationWriter<typeof application>('collective');
    const checkpoint = save.getHydrationCheckpoint();
    await save(edited);
    assert.deepEqual(save.mergeLocalDrafts([], [edited], checkpoint), [edited]);
    assert.deepEqual(save.mergeLocalDrafts([], [edited], save.getHydrationCheckpoint()), []);
  });

  it('does not restore a pending draft for a different account or override a submitted dossier', async () => {
    mock.method(globalThis, 'fetch', async () => unavailable());
    const save = createProgramApplicationWriter<typeof application>('collective');
    await assert.rejects(save(edited), /Unavailable/);
    setApiActorContext({ userId: 'someone-else', role: 'STUDENT' });
    assert.equal(save.getSaveStatus(edited.id), undefined);
    assert.deepEqual(save.mergeLocalDrafts([], [edited]), []);

    setApiActorContext(actor);
    const submitted = { ...application, status: 'school_review' };
    assert.deepEqual(save.mergeLocalDrafts([submitted], [edited]), [submitted]);
    assert.equal(save.getSaveStatus(edited.id), undefined);
  });

  it('keeps writes to the same dossier ordered when the active account changes', async () => {
    let finishFirst!: (response: Response) => void;
    const firstResponse = new Promise<Response>((resolve) => { finishFirst = resolve; });
    let signalFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => { signalFirstStarted = resolve; });
    let count = 0;
    mock.method(globalThis, 'fetch', () => {
      if (++count !== 1) return Promise.resolve(ack());
      signalFirstStarted();
      return firstResponse;
    });
    const save = createProgramApplicationWriter<typeof application>('collective');
    const first = save(application);
    await firstStarted;
    setApiActorContext({ userId: 'someone-else', role: 'STUDENT' });
    const second = save(edited);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(count, 1);
    finishFirst(ack(application));
    await Promise.all([first, second]);
    assert.equal(count, 2);
    assert.equal(save.getSaveStatus(edited.id), 'saved');
    setApiActorContext(actor);
    assert.equal(save.getSaveStatus(application.id), 'saved');
  });

  it('expects confirmation for the written dossier even when the server returns HTTP 200', async () => {
    mock.method(globalThis, 'fetch', async () => ack({ ...edited, id: 'another-dossier' }));
    const save = createProgramApplicationWriter<typeof application>('white-bird');
    await assert.rejects(save(edited), /chưa xác nhận lưu hồ sơ/);
    assert.equal(save.getSaveStatus(edited.id), 'failed');
  });
});
