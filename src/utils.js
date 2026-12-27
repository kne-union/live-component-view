export const isLivePackageContent = value => {
  if (!value) {
    return false;
  }
  if (typeof value !== 'string') {
    return true;
  }
  const text = value.trim();
  return text.startsWith('LIVEPKG1:') || (text.startsWith('{') && text.includes('"manifest"') && text.includes('"files"'));
};
