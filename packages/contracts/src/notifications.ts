export interface NotificationView {
  id: string;
  title: string;
  body: string;
  read: boolean;
  createdAt: string;
}
export interface NotificationList {
  items: NotificationView[];
  unread: number;
}
