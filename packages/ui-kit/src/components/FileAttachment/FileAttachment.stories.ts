import type { Meta, StoryObj } from '@storybook/vue3-vite';
import FileAttachment from './FileAttachment.vue';

const meta = {
  title: 'Components/Chat/FileAttachment',
  component: FileAttachment,
  tags: ['autodocs'],
  parameters: {
    docs: {
      description: {
        component:
          'A file or diagnostic report in chat. The file variant keeps the extension visible and chooses an icon from the file type. Use preserveExtension to show the suffix in a diagnostics row. Use the tile layout inside a square preview in a composer. Supply a download URL when ready, an onDownload handler to confirm a download, or use the actions slot for draft actions.'
      }
    }
  },
  args: { name: 'voiceroom-diagnostics-2026-11-27-1402.txt', bytes: 18432 }
} satisfies Meta<typeof FileAttachment>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = { args: { url: '/example-diagnostics.txt' } };
export const Uploading: Story = {};
export const ChatFile = {
  args: {
    kind: 'file',
    name: 'quarterly-report-with-very-long-name.zip',
    mimeType: 'application/zip',
    bytes: 2621440,
    url: '/example.zip'
  }
} satisfies Story;

export const DraftTile: Story = {
  args: { ...ChatFile.args, layout: 'tile', url: null },
  render: (args) => ({
    components: { FileAttachment },
    setup: () => ({ args }),
    template: `<div style="inline-size: calc(var(--size-56) + var(--space-16)); aspect-ratio: 1; border: 1px solid var(--vr-line-strong); border-radius: var(--radius-12); background: var(--vr-bg)">
      <FileAttachment v-bind="args" />
    </div>`
  })
};
