// SPDX-License-Identifier: AGPL-3.0-only
// Signs on files and folders in Dolphin.
#include "app.h"

#include <KOverlayIconPlugin>
#include <QUrl>
#include <utility>

namespace
{
// Of a folder with more files only some change their signs by themselves
constexpr int MOST_KNOWN = 5000;
constexpr int AT_ONCE = 500;
}

class DainasOverlay : public KOverlayIconPlugin
{
    Q_PLUGIN_METADATA(IID "com.sixdainas.cloud.overlay")
    Q_OBJECT
public:
    explicit DainasOverlay(QObject *parent = nullptr)
        : KOverlayIconPlugin(parent)
    {
        // Many questions of one moment go out together
        m_soon.setSingleShot(true);
        m_soon.setInterval(20);
        connect(&m_soon, &QTimer::timeout, this, &DainasOverlay::askForNew);
        connect(&m_app, &App::news, this, [this] {
            look(m_known.keys());
        });
        connect(&m_app, &App::gone, this, [this] {
            for (const QString &path : m_known.keys()) {
                show(path, QString());
            }
        });
    }

    QStringList getOverlays(const QUrl &item) override
    {
        if (!item.isLocalFile()) {
            return {};
        }
        const QString path = item.toLocalFile();
        const auto known = m_known.constFind(path);
        if (known != m_known.constEnd()) {
            return signs(*known);
        }
        if (m_known.size() >= MOST_KNOWN) {
            m_known.erase(m_known.begin());
        }
        m_known.insert(path, QString()); // Also others: the app may start later, with this folder
        if (m_app.isOurs(path)) {
            m_new.append(path);
            m_soon.start();
        }
        return {};
    }

private:
    static QStringList signs(const QString &state)
    {
        const QString sign = state == QLatin1String("same") ? QStringLiteral("synced")
            : state == QLatin1String("passing") || state == QLatin1String("waits") ? QStringLiteral("syncing")
            : state == QLatin1String("two")                                        ? QStringLiteral("two-versions")
                                                                                   : QString();
        return sign.isEmpty() ? QStringList() : QStringList(QStringLiteral("emblem-com.sixdainas.cloud-") + sign);
    }

    void show(const QString &path, const QString &state)
    {
        const auto it = m_known.find(path);
        if (it == m_known.end()) {
            return;
        }
        const QString before = std::exchange(*it, state);
        // Dolphin may ask for more files at once, so nothing of the list is held here
        if (signs(before) != signs(state)) {
            Q_EMIT overlaysChanged(QUrl::fromLocalFile(path), signs(state));
        }
    }

    void askForNew()
    {
        look(m_new);
        m_new.clear();
    }

    void look(const QStringList &all)
    {
        QStringList paths;
        for (const QString &path : all) {
            if (m_app.isOurs(path)) {
                paths.append(path);
            } else {
                show(path, QString()); // For example signed out
            }
        }
        for (int i = 0; i < paths.size(); i += AT_ONCE) {
            const QStringList some = paths.mid(i, AT_ONCE);
            m_app.ask({{QStringLiteral("look"), QJsonArray::fromStringList(some)}}, [this, some](const QJsonObject &said) {
                const QJsonArray states = said.value(QStringLiteral("states")).toArray();
                for (int k = 0; k < states.size() && k < some.size(); k++) {
                    show(some[k], states[k].toString());
                }
            });
        }
    }

    App m_app;
    QHash<QString, QString> m_known;
    QStringList m_new;
    QTimer m_soon;
};

#include "overlay.moc"
