// Classic script for the document head. The module bundle is too late: the
// splash has already painted with the default colours. No module, defer or
// async — the parser runs it before the body.
import { paintStartupSplash } from './startup-splash';

paintStartupSplash();
