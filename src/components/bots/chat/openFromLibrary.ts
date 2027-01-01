import { readLibraryArtifact } from '../../../features/library/libraryClient';
import { openArtifact } from '../../../features/library/openedArtifact';
import { addFromLibrary, chatDraft } from './draft';

/** Opens something in your library over the chat, as it is now, and says which version that is. */
export async function openFromLibrary(botId: string, id: string): Promise<number> {
  const { artifact } = await readLibraryArtifact(id);
  openArtifact({
    artifact,
    draftKey: null,
    onAddToChat: () => addFromLibrary(chatDraft(botId), id),
  });
  return artifact.currentVersion;
}
