// SPDX-License-Identifier: AGPL-3.0-only
// The menu of files and folders in Dolphin.
#include "app.h"

#include <KAbstractFileItemActionPlugin>
#include <KFileItemListProperties>
#include <KPluginFactory>
#include <QAction>
#include <QClipboard>
#include <QGuiApplication>
#include <QIcon>
#include <QMenu>
#include <QUrl>

class DainasActions : public KAbstractFileItemActionPlugin
{
    Q_OBJECT
public:
    explicit DainasActions(QObject *parent, const QVariantList & = {})
        : KAbstractFileItemActionPlugin(parent)
    {
    }

    QList<QAction *> actions(const KFileItemListProperties &chosen, QWidget *parent) override
    {
        const QList<QUrl> urls = chosen.urlList();
        if (urls.size() != 1 || !urls.first().isLocalFile()) {
            return {};
        }
        m_app.waitForRoots();
        const QString path = urls.first().toLocalFile();
        if (!m_app.isOurs(path)) {
            return {};
        }
        auto *menu = new QMenu(parent);
        const auto add = [&](const char *what, const QString &words) {
            const QString act = QString::fromLatin1(what);
            connect(menu->addAction(words), &QAction::triggered, this, [this, act, path] {
                m_app.ask({{QStringLiteral("do"), act}, {QStringLiteral("path"), path}}, [](const QJsonObject &said) {
                    const QString link = said.value(QStringLiteral("link")).toString();
                    if (!link.isEmpty()) {
                        QGuiApplication::clipboard()->setText(link);
                    }
                });
            });
        };
        add("share", QStringLiteral("Share (in web)"));
        add("link", QStringLiteral("Copy link"));
        if (!chosen.isDirectory()) {
            add("versions", QStringLiteral("Versions (in web)"));
        }
        add("open", QStringLiteral("Open on the web"));
        auto *top = new QAction(QIcon::fromTheme(QStringLiteral("com.sixdainas.cloud")), QStringLiteral("&6DAiNAS Cloud"), parent);
        top->setMenu(menu);
        return {top};
    }

private:
    App m_app;
};

K_PLUGIN_CLASS_WITH_JSON(DainasActions, "actions.json")

#include "actions.moc"
