import { fireEvent, render, screen, within } from '@testing-library/vue';
import { describe, expect, it, vi } from 'vitest';
import { FileAttachment } from '../../src/components';
import story, {
  ChatFile,
  DraftTile,
  Ready,
  Uploading
} from '../../src/components/FileAttachment/FileAttachment.stories';

const { name } = story.args;

describe('FileAttachment', () => {
  it('shows the filename and size and links to the file as a download', () => {
    render(FileAttachment, { props: { ...story.args, ...Ready.args } });
    expect(screen.getByText(name).getAttribute('title')).toBe(name);
    expect(screen.getByText('Диагностика · 18 КБ')).toBeTruthy();
    expect(screen.queryByRole('group')).toBeNull();
    const link = screen.getByRole('link', { name: 'Скачать файл' });
    expect(link.getAttribute('href')).toBe('/example-diagnostics.txt');
    expect(link.getAttribute('download')).toBe(name);
  });

  it('shows short files in bytes and leaves the download unavailable during upload', () => {
    render(FileAttachment, { props: { ...story.args, ...Uploading.args, bytes: 52 } });
    expect(screen.getByText('Диагностика · 52 Б')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('keeps the file extension separate from the shrinking stem and exposes the full name', () => {
    const { name: fullName } = ChatFile.args;
    render(FileAttachment, { props: ChatFile.args });
    const filename = screen.getByTitle(fullName);
    expect(filename.textContent).toBe(fullName);
    expect([...filename.children].map((part) => part.textContent)).toEqual([
      'quarterly-report-with-very-long-name',
      '.zip'
    ]);
    expect(screen.getByText('2,5 МБ')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Скачать файл' });
    expect(link.getAttribute('download')).toBe(fullName);
    expect(link.getAttribute('aria-description')).toBe(fullName);
    expect(filename.closest('.ui-file-attachment')?.querySelector('svg.lucide-file-archive')).toBeTruthy();
  });

  it('shows the type icon and uppercase extension in a draft tile named after the full file', () => {
    const { name: fullName } = ChatFile.args;
    render(FileAttachment, { props: { ...ChatFile.args, ...DraftTile.args } });
    const tile = screen.getByRole('group', { name: fullName });
    expect(tile.querySelector('svg.lucide-file-archive')).toBeTruthy();
    expect(within(tile).getByText('ZIP')).toBeTruthy();
    const filename = within(tile).getByTitle(fullName);
    expect(filename.textContent).toBe(fullName);
    expect(filename.querySelector('.ui-file-attachment__stem')?.textContent).toBe(
      'quarterly-report-with-very-long-name'
    );
    expect(filename.querySelector('.ui-file-attachment__extension')?.textContent).toBe('.zip');
    expect(within(tile).queryByText('2,5 МБ')).toBeNull();
  });

  it('can preserve the extension in a diagnostics row with the same caption and download', () => {
    render(FileAttachment, { props: { ...story.args, ...Ready.args, preserveExtension: true } });
    const filename = screen.getByTitle(name);
    expect(filename.textContent).toBe(name);
    expect(filename.querySelector('.ui-file-attachment__extension')?.textContent).toBe('.txt');
    expect(screen.getByText('Диагностика · 18 КБ')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Скачать файл' }).getAttribute('download')).toBe(name);
  });

  it('delegates an intercepted download to the caller without exposing a link', async () => {
    const onDownload = vi.fn();
    render(FileAttachment, { props: { ...ChatFile.args, bytes: 2048, onDownload } });
    expect(screen.getByText('2 КБ')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Скачать файл' }));
    expect(onDownload).toHaveBeenCalledOnce();
  });

  it.each([
    ['image/tiff', 'file-image'],
    ['audio/ogg', 'file-audio'],
    ['video/mp4', 'file-video'],
    ['application/pdf', 'file-text'],
    ['application/octet-stream', 'file']
  ])('uses the file type %s to choose its icon even without an extension', (mimeType, icon) => {
    const { container } = render(FileAttachment, { props: { name: 'upload', bytes: 42, kind: 'file', mimeType } });
    expect(container.querySelector(`svg.lucide-${icon}`)).toBeTruthy();
    expect(screen.getByText('42 Б')).toBeTruthy();
  });
});
