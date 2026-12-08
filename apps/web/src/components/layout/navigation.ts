import {
  Bell,
  Building2,
  CheckSquare,
  Clock,
  FolderClosed,
  LayoutDashboard,
  Settings,
  Share2,
  Star,
  Trash2,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Roadmap phase that delivers the feature behind this page (docs/08). */
  phase: number;
  description: string;
  group?: 'admin';
}

/** Sidebar order follows the brief (§4 Main Sidebar). */
export const NAV_ITEMS: readonly NavItem[] = [
  {
    to: '/',
    label: 'Dashboard',
    icon: LayoutDashboard,
    phase: 9,
    description: 'Your documents, approvals and team activity at a glance.',
  },
  {
    to: '/my-documents',
    label: 'My Documents',
    icon: UserRound,
    phase: 4,
    description: 'Your personal library.',
  },
  {
    to: '/company',
    label: 'Company Documents',
    icon: Building2,
    phase: 4,
    description: 'Company-wide shared library.',
  },
  {
    to: '/departments',
    label: 'Department Workspaces',
    icon: FolderClosed,
    phase: 4,
    description: 'Libraries for each department you belong to.',
  },
  {
    to: '/shared-with-me',
    label: 'Shared With Me',
    icon: UsersRound,
    phase: 5,
    description: 'Documents colleagues have shared with you.',
  },
  {
    to: '/shared-by-me',
    label: 'Shared By Me',
    icon: Share2,
    phase: 5,
    description: 'Documents you have shared, and with whom.',
  },
  {
    to: '/recent',
    label: 'Recent Documents',
    icon: Clock,
    phase: 4,
    description: 'Documents you opened recently.',
  },
  {
    to: '/favourites',
    label: 'Favourites',
    icon: Star,
    phase: 4,
    description: 'Documents and folders you starred.',
  },
  {
    to: '/approvals',
    label: 'Approvals',
    icon: CheckSquare,
    phase: 7,
    description: 'Documents waiting for your review, and ones you submitted.',
  },
  {
    to: '/notifications',
    label: 'Notifications',
    icon: Bell,
    phase: 8,
    description: 'Shares, edits, approvals and other updates.',
  },
  {
    to: '/recycle-bin',
    label: 'Recycle Bin',
    icon: Trash2,
    phase: 4,
    description: 'Deleted items you can restore.',
  },
  {
    to: '/admin',
    label: 'Administration',
    icon: Settings,
    phase: 9,
    description: 'Users, departments, permissions, audit and system settings.',
    group: 'admin',
  },
];
