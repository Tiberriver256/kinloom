import { useStaticSearch } from 'fumadocs-core/search/client';
import {
  SearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SharedProps,
} from 'fumadocs-ui/components/dialog/search';
import type React from 'react';
import { withBasePath } from '../lib/basePath.js';

export const GuideSearchDialog: React.FC<SharedProps> = (props) => {
  const searchState = useStaticSearch({
    from: withBasePath('/api/search.json'),
  });

  return (
    <SearchDialog {...searchState} {...props}>
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput placeholder="Search the user guide…" />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList />
      </SearchDialogContent>
    </SearchDialog>
  );
};

export default GuideSearchDialog;
